import {
  isProxyObject,
  unstable_batchAsWrite as batchAsWrite,
  unstable_isRef as isRef,
} from 'valtio/vanilla';

import { ownKeysKey, proxyStates } from './internals.js';
import { createWatcher, enqueue, lastId, stopWatcher } from './queue.js';
import {
  collectReads,
  getStoredChild,
  onlyPresence,
  readToSeal,
  type Reads,
} from './tracker.js';

// Calls the listener at the write, before any subscription is delivered.
const addListener = (
  proxyObject: object,
  listener: () => void,
  keys?: (string | symbol)[],
): (() => void) => {
  const proxyState = proxyStates.get(proxyObject)!;
  const { buildingBlocks } = proxyState;
  return buildingBlocks.addListener(buildingBlocks, proxyState, listener, keys);
};

const listenToReads = (
  reads: Reads,
  listen: (proxyObject: object, keys?: (string | symbol)[]) => void,
) => {
  const wholeProxies = new Set<object>();
  reads.forEach((values, proxyObject) => {
    const { target } = proxyStates.get(proxyObject)!;
    // Valtio seals a new collection. The keys of a sealed object can't change.
    if (values.get(ownKeysKey) === readToSeal && Object.isSealed(target)) {
      values.delete(ownKeysKey);
      if (!values.size) {
        reads.delete(proxyObject);
      }
    }
  });
  reads.forEach((values, proxyObject) => {
    if (values.size) {
      listen(proxyObject, [...values.keys()]);
    }
    const { target, children } = proxyStates.get(proxyObject)!;
    values.forEach((value, key) => {
      if (value === onlyPresence) {
        return;
      }
      // Nothing re-runs the effect to read a child that it wrote after reading.
      const child = getStoredChild(target, key);
      // A nested object with no reads or writes under it is used whole.
      if (child && !reads.has(child)) {
        wholeProxies.add(child);
      }
      // Another enhancer or a getter can return a proxy that isn't a child.
      const nested = value as object;
      if (
        isProxyObject(nested) &&
        !reads.has(nested) &&
        // One that was marked with ref after a setter took it is still linked.
        (!isRef(nested) || children.get(key)?.[0].proxy === nested)
      ) {
        wholeProxies.add(nested);
      }
    });
  });
  wholeProxies.forEach((proxyObject) => listen(proxyObject));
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
        listenToReads(reads, (proxyObject, keys) => {
          removeListeners.push(addListener(proxyObject, listener, keys));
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
