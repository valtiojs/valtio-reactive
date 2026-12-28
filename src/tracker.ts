import type { Unstable_BuildingBlocks as BuildingBlocks } from 'valtio/vanilla';

import { ownKeysKey, proxyStates, targetStates } from './internals.js';

type Key = string | symbol;

// The keys read of each proxy, with their values. One only written to has none.
export type Reads = Map<object, Map<Key, unknown>>;

let currentReads: Reads | undefined;

export const collectReads = (reads: Reads | undefined, fn: () => void) => {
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
  const proxyState = targetStates.get(target);
  // Creating a proxy writes to it, which isn't a write of the effect.
  if (!proxyState || proxyState.initializing) {
    return undefined;
  }
  const { proxy: proxyObject } = proxyState;
  let values = currentReads.get(proxyObject);
  if (!values) {
    currentReads.set(proxyObject, (values = new Map()));
  }
  return values;
};

// The value of a key whose descriptor or presence was read, but not its value.
const onlyPresence = Symbol();

const recordPresence = (target: object, key: Key) => {
  const values = getValues(target);
  // Object.keys and a spread read each descriptor after the own keys.
  if (values && !values.has(ownKeysKey) && !values.has(key)) {
    values.set(key, onlyPresence);
  }
};

const getStoredValue = (target: object, key: Key): unknown =>
  Reflect.getOwnPropertyDescriptor(target, key)?.value;

// On the building blocks, which other enhancers copy.
const trackedKey = Symbol();

export const isTracked = (proxyObject: object): boolean =>
  trackedKey in proxyStates.get(proxyObject)!.buildingBlocks;

/**
 * An enhancer that makes `effect` and `computed` track the reads of a proxy.
 * `proxy`, `proxyMap` and `proxySet` from `valtio-reactive` include it. Use it
 * to combine tracking with the enhancers of other libraries, and put it first,
 * so that it sees what they return.
 *
 * @example
 * import { proxy } from 'valtio';
 * const state = proxy(
 *   { count: 0 },
 *   { unstable_enhancers: [unstable_trackReads, otherEnhancer] },
 * );
 */
export function trackReads(blocks: BuildingBlocks): BuildingBlocks {
  // A trap can be undefined, or inherited if the handler is a class instance.
  const { handler } = blocks;
  const trackingHandler: typeof handler & { __proto__: object } = {
    __proto__: handler,
    ...handler,
    get(target, key, receiver) {
      let value: unknown;
      try {
        value = handler.get
          ? handler.get(target, key, receiver)
          : Reflect.get(target, key, receiver);
        return value;
      } finally {
        getValues(target)?.set(key, value);
      }
    },
    has(target, key) {
      recordPresence(target, key);
      return handler.has ? handler.has(target, key) : Reflect.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      recordPresence(target, key);
      return handler.getOwnPropertyDescriptor
        ? handler.getOwnPropertyDescriptor(target, key)
        : Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      getValues(target)?.set(ownKeysKey, undefined);
      return handler.ownKeys
        ? handler.ownKeys(target)
        : Reflect.ownKeys(target);
    },
    set(target, key, value, receiver) {
      const values = getValues(target);
      const wasRead = values?.has(key);
      // A getter or another enhancer can return an object that isn't stored here.
      const readStored =
        wasRead && values!.get(key) === getStoredValue(target, key);
      const result = handler.set
        ? handler.set(target, key, value, receiver)
        : Reflect.set(target, key, value, receiver);
      if (readStored) {
        // Nothing re-runs the effect to read the object that it wrote.
        values!.set(key, getStoredValue(target, key));
      } else if (!wasRead && values?.get(key) === onlyPresence) {
        // JavaScript reads the descriptor of the key that it writes.
        values.delete(key);
      }
      return result;
    },
    deleteProperty(target, key) {
      getValues(target);
      return handler.deleteProperty
        ? handler.deleteProperty(target, key)
        : Reflect.deleteProperty(target, key);
    },
  };
  const trackingBlocks = {
    ...blocks,
    handler: trackingHandler,
    // What another enhancer reads here isn't read by the effect that writes.
    notifyUpdate: (...args: Parameters<typeof blocks.notifyUpdate>) =>
      collectReads(undefined, () => blocks.notifyUpdate(...args)),
    [trackedKey]: true,
  };
  return trackingBlocks;
}
