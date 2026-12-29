import {
  unstable_batchAsWrite as batchAsWrite,
  unstable_isRef as isRef,
  type Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';

import { createWatcher, enqueue, lastId, stopWatcher } from './queue.js';
import {
  collectReads,
  getStoredChild,
  globalState,
  onlyPresence,
  readToSeal,
  type Reads,
} from './tracker.js';

// Calls the listener at the write, before any subscription is delivered.
const addListener = (
  proxyState: ProxyState,
  listener: () => void,
  keys?: (string | symbol)[],
): (() => void) => {
  const { buildingBlocks } = proxyState;
  return buildingBlocks.addListener(buildingBlocks, proxyState, listener, keys);
};

const listenToReads = (
  reads: Reads,
  listen: (proxyState: ProxyState, keys?: (string | symbol)[]) => void,
) => {
  const wholeProxies = new Set<ProxyState>();
  reads.forEach((values, proxyState) => {
    const { ownKeysKey } = globalState;
    // Valtio seals a new collection. The keys of a sealed object can't change.
    if (
      values.get(ownKeysKey) === readToSeal &&
      Object.isSealed(proxyState.target)
    ) {
      values.delete(ownKeysKey);
      if (!values.size) {
        reads.delete(proxyState);
      }
    }
  });
  reads.forEach((values, proxyState) => {
    if (values.size) {
      listen(proxyState, [...values.keys()]);
    }
    values.forEach((value, key) => {
      if (value === onlyPresence) {
        return;
      }
      // Nothing re-runs the effect to read a child that it wrote after reading.
      const child = getStoredChild(proxyState, key);
      // A nested object with no reads or writes under it is used whole.
      if (child && !reads.has(child)) {
        wholeProxies.add(child);
      }
      // Another enhancer or a getter can return a proxy that isn't a child.
      const nested = globalState.proxyStates.get(value as object);
      if (
        nested &&
        !reads.has(nested) &&
        // One that was marked with ref after a setter took it is still linked.
        (!isRef(nested.proxy) || proxyState.children.get(key)?.[0] === nested)
      ) {
        wholeProxies.add(nested);
      }
    });
  });
  wholeProxies.forEach((proxyState) => listen(proxyState));
};

type Unwatch = () => void;

export const watch = (fn: () => void, isComputed = false): Unwatch => {
  let removeListeners: (() => void)[] = [];
  let running = false;
  // What an enhancer reads for a listener isn't read by an outer effect.
  const listen = (reads: Reads) =>
    collectReads(undefined, () => {
      const removePrevListeners = removeListeners;
      removeListeners = [];
      // A new one each time, so that removing the previous one keeps it.
      const listener = () => {
        // The writes of `fn` don't run it again.
        if (!running) {
          enqueue(watcher);
        }
      };
      try {
        listenToReads(reads, (proxyState, keys) => {
          removeListeners.push(addListener(proxyState, listener, keys));
        });
      } finally {
        // Last, since forgetting a proxy and adding it again is slow in valtio.
        removePrevListeners.forEach((removeListener) => removeListener());
      }
    });
  const unwatch = () => {
    if (!watcher.stopped) {
      stopWatcher(watcher);
      listen(new Map());
    }
  };
  const run = () => {
    const reads: Reads = new Map();
    running = true;
    try {
      collectReads(reads, fn);
    } finally {
      running = false;
      if (!watcher.stopped) {
        listen(reads);
      }
    }
  };
  const watcher = createWatcher(run, isComputed);
  // What the writes of `fn` trigger runs after the batch, when it listens.
  batchAsWrite(() => {
    try {
      run();
    } catch (error) {
      unwatch();
      throw error;
    }
  });
  if (
    process.env.NODE_ENV !== 'production' &&
    !removeListeners.length &&
    lastId === watcher.id
  ) {
    console.warn(
      'An effect or a computed property read no tracked state, so it will not run again. Read the properties of state created with proxy(), proxyMap() or proxySet() from valtio-reactive, or with unstable_trackReads.',
    );
  }
  return unwatch;
};
