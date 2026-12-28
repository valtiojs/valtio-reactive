import {
  isProxyObject,
  unstable_batchAsWrite as batchAsWrite,
  unstable_isRef as isRef,
} from 'valtio/vanilla';

import { ownKeysKey, proxyStates } from './internals.js';
import { createWatcher, enqueue, lastId, stopWatcher } from './queue.js';
import { collectReads, type Reads } from './tracker.js';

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

const listenToReads = (reads: Reads, listener: () => void): (() => void)[] => {
  const removeListeners: (() => void)[] = [];
  const wholeProxies = new Set<object>();
  reads.forEach((values, proxyObject) => {
    const { target } = proxyStates.get(proxyObject)!;
    // Valtio seals a new collection, which reads its keys. They can't change.
    if (values.has(ownKeysKey) && Object.isSealed(target)) {
      values.delete(ownKeysKey);
      if (!values.size) {
        reads.delete(proxyObject);
      }
    }
  });
  reads.forEach((values, proxyObject) => {
    if (values.size) {
      removeListeners.push(
        addListener(proxyObject, listener, [...values.keys()]),
      );
    }
    const { children } = proxyStates.get(proxyObject)!;
    values.forEach((value, key) => {
      // A nested object with no reads or writes under it is used whole.
      if (isProxyObject(value) && !reads.has(value as object)) {
        // One that was marked with ref after it was stored is still a child.
        if (children.has(key) || !isRef(value as object)) {
          wholeProxies.add(value as object);
        }
      }
    });
  });
  wholeProxies.forEach((proxyObject) => {
    removeListeners.push(addListener(proxyObject, listener));
  });
  return removeListeners;
};

type Unwatch = () => void;

export const watch = (fn: () => void, isComputed = false): Unwatch => {
  let removeListeners: (() => void)[] = [];
  let running = false;
  const listen = (reads: Reads) => {
    const removePrevListeners = removeListeners;
    // The writes of `fn` don't run it again.
    removeListeners = listenToReads(reads, () => {
      if (!running) {
        enqueue(watcher);
      }
    });
    // Last, since forgetting a proxy and adding it again is slow in valtio.
    removePrevListeners.forEach((removeListener) => removeListener());
  };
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
