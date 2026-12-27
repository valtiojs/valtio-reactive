import type { Unstable_Enhancer as Enhancer } from 'valtio/vanilla';

import { ownKeysKey, proxyStates, targetStates } from './internals.js';

type Key = string | symbol;

// The keys read of each proxy, with their values. One only written to has none.
export type Reads = Map<object, Map<Key, unknown>>;

let currentReads: Reads | undefined;

export const collectReads = (reads: Reads, fn: () => void) => {
  const prevReads = currentReads;
  currentReads = reads;
  try {
    fn();
  } finally {
    currentReads = prevReads;
  }
};

const getValues = (target: object): Map<Key, unknown> | undefined => {
  if (!currentReads) {
    return undefined;
  }
  // Not the receiver, which can be an object that inherits from the proxy.
  const { proxy: proxyObject, initializing } = targetStates.get(target)!;
  // Creating a proxy writes to it, which isn't a write of the effect.
  if (initializing) {
    return undefined;
  }
  let values = currentReads.get(proxyObject);
  if (!values) {
    currentReads.set(proxyObject, (values = new Map()));
  }
  return values;
};

const recordPresence = (target: object, key: Key) => {
  const values = getValues(target);
  // Object.keys and a spread read each descriptor after the own keys.
  if (values && !values.has(ownKeysKey) && !values.has(key)) {
    values.set(key, undefined);
  }
};

const getStoredValue = (target: object, key: Key): unknown =>
  Reflect.getOwnPropertyDescriptor(target, key)?.value;

export const discardReads = (proxyObject: object) => {
  currentReads?.delete(proxyObject);
};

const trackingHandlers = new WeakSet<object>();

export const isTracked = (proxyObject: object): boolean =>
  trackingHandlers.has(proxyStates.get(proxyObject)!.buildingBlocks.handler);

export const trackReads: Enhancer = (blocks) => {
  const handler = {
    get: Reflect.get,
    has: Reflect.has,
    getOwnPropertyDescriptor: Reflect.getOwnPropertyDescriptor,
    ownKeys: Reflect.ownKeys,
    set: Reflect.set,
    deleteProperty: Reflect.deleteProperty,
    ...blocks.handler,
  };
  const trackingHandler: typeof blocks.handler = {
    ...handler,
    get(target, key, receiver) {
      const value: unknown = handler.get(target, key, receiver);
      getValues(target)?.set(key, value);
      return value;
    },
    has(target, key) {
      recordPresence(target, key);
      return handler.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      recordPresence(target, key);
      return handler.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      getValues(target)?.set(ownKeysKey, undefined);
      return handler.ownKeys(target);
    },
    set(target, key, value, receiver) {
      const values = getValues(target);
      const wasRead = values?.has(key);
      // A getter or another enhancer can return an object that isn't stored here.
      const readStored =
        wasRead && values!.get(key) === getStoredValue(target, key);
      const result = handler.set(target, key, value, receiver);
      if (readStored) {
        // Nothing re-runs the effect to read the object that it wrote.
        values!.set(key, getStoredValue(target, key));
      } else if (!wasRead) {
        // JavaScript reads the descriptor of the key that it writes.
        values?.delete(key);
      }
      return result;
    },
    deleteProperty(target, key) {
      getValues(target);
      return handler.deleteProperty(target, key);
    },
  };
  trackingHandlers.add(trackingHandler);
  return { ...blocks, handler: trackingHandler };
};
