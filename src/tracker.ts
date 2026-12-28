import type { Unstable_BuildingBlocks as BuildingBlocks } from 'valtio/vanilla';

import {
  defaultBlocks,
  ownKeysKey,
  proxyStates,
  targetStates,
} from './internals.js';

type Key = string | symbol;

// The keys read of each proxy, with their values except the child proxies, which
// the effect can replace. One only written to has none.
export type Reads = Map<object, Map<Key, unknown>>;

// The value of a key whose descriptor or presence was read, but not its value.
export const onlyPresence = Symbol();

// The value of the own keys if only sealing the object read them.
export const readToSeal = Symbol();

let currentReads: Reads | undefined;

export const collectReads = <T>(reads: Reads | undefined, fn: () => T): T => {
  const prevReads = currentReads;
  currentReads = reads;
  try {
    return fn();
  } finally {
    currentReads = prevReads;
  }
};

// Another object can inherit from the proxy and be the receiver of its traps, so
// the target tells which proxy it is.
const ensureValues = (target: object): Map<Key, unknown> | undefined => {
  if (!currentReads) {
    return undefined;
  }
  const proxyState = targetStates.get(target);
  // Creating a proxy writes to it, which isn't a write of the effect.
  if (!proxyState || proxyState.initializing) {
    return undefined;
  }
  let values = currentReads.get(proxyState.proxy);
  if (!values) {
    currentReads.set(proxyState.proxy, (values = new Map()));
  }
  return values;
};

const isAccessor = (target: object, key: Key): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(target, key);
  return !desc || !('value' in desc);
};

// Valtio also has a child for what a setter took, which it may not have stored.
export const getStoredChild = (
  target: object,
  key: Key,
): object | undefined => {
  const child = targetStates.get(target)!.children.get(key)?.[0].proxy;
  return child && !isAccessor(target, key) ? child : undefined;
};

const recordValue = (target: object, key: Key, value: unknown) => {
  // Without a value, the child that is there after the run is used.
  ensureValues(target)?.set(
    key,
    value === getStoredChild(target, key) ? undefined : value,
  );
};

const recordPresence = (target: object, key: Key) => {
  const values = ensureValues(target);
  // Object.keys and a spread read each descriptor after the own keys.
  if (values && !values.has(ownKeysKey) && !values.has(key)) {
    values.set(key, onlyPresence);
  }
};

const recordOwnKeys = (target: object) => {
  const values = ensureValues(target);
  if (values) {
    const isSealing = !Object.isExtensible(target) && !Object.isSealed(target);
    values.set(ownKeysKey, isSealing ? readToSeal : undefined);
  }
};

const trapNames = Object.getOwnPropertyNames(
  Reflect,
) as (keyof ProxyHandler<object>)[];

// The handler of an enhancer can be a class instance, or leave a trap undefined.
const bindTraps = (handler: ProxyHandler<object>): ProxyHandler<object> =>
  Object.fromEntries(
    trapNames.flatMap((name) => {
      const trap = handler[name];
      return trap ? [[name, trap.bind(handler)]] : [];
    }),
  );

type Block = (...args: unknown[]) => unknown;

// What another enhancer reads in its blocks isn't read by the effect.
const pauseReads = (blocks: BuildingBlocks): Partial<BuildingBlocks> =>
  Object.fromEntries(
    Object.entries(defaultBlocks).flatMap(([name, defaultBlock]) => {
      const block = blocks[name as keyof BuildingBlocks];
      return name === 'handler' || block === defaultBlock
        ? []
        : [
            [
              name,
              function (this: unknown, ...args: unknown[]) {
                return collectReads(undefined, () =>
                  (block as Block).apply(this, args),
                );
              },
            ],
          ];
    }),
  );

// On the building blocks, which other enhancers copy.
const trackedKey = Symbol();

export const isTracked = (proxyObject: object): boolean =>
  trackedKey in proxyStates.get(proxyObject)!.buildingBlocks;

const addTracking = (blocks: BuildingBlocks): BuildingBlocks => {
  const traps = {
    get: Reflect.get,
    has: Reflect.has,
    getOwnPropertyDescriptor: Reflect.getOwnPropertyDescriptor,
    ownKeys: Reflect.ownKeys,
    set: Reflect.set,
    deleteProperty: Reflect.deleteProperty,
    ...bindTraps(blocks.handler),
  };
  const handler = Object.freeze<typeof blocks.handler>({
    ...traps,
    get(target, key, receiver) {
      let value: unknown;
      try {
        value = traps.get(target, key, receiver);
        return value;
      } finally {
        recordValue(target, key, value);
      }
    },
    has(target, key) {
      recordPresence(target, key);
      return traps.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      recordPresence(target, key);
      return traps.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      recordOwnKeys(target);
      return traps.ownKeys(target);
    },
    set(target, key, value, receiver) {
      const values = ensureValues(target);
      const wasRead = values?.has(key);
      const result = traps.set(target, key, value, receiver);
      // JavaScript reads the descriptor of the key that it writes, unless a setter
      // takes the value.
      if (
        !wasRead &&
        values?.get(key) === onlyPresence &&
        !isAccessor(target, key)
      ) {
        values.delete(key);
      }
      return result;
    },
    deleteProperty(target, key) {
      ensureValues(target);
      return traps.deleteProperty(target, key);
    },
  });
  const trackingBlocks = {
    ...blocks,
    ...pauseReads(blocks),
    handler,
    [trackedKey]: true,
  };
  return trackingBlocks;
};

// Most proxies have no other enhancer, so they share it. An enhancer that changes
// it would change them all.
const trackedDefaultBlocks = Object.freeze(addTracking(defaultBlocks));

/**
 * An enhancer that makes `effect` and `computed` track the reads of a proxy.
 * `proxy`, `proxyMap` and `proxySet` from `valtio-reactive` include it. Use it
 * to combine tracking with the enhancers of other libraries, and put it first,
 * so that it sees what they return.
 *
 * @example
 * import { proxy } from 'valtio';
 * import { unstable_trackReads } from 'valtio-reactive';
 *
 * const state = proxy(
 *   { count: 0 },
 *   { unstable_enhancers: [unstable_trackReads, otherEnhancer] },
 * );
 */
export function trackReads(blocks: BuildingBlocks): BuildingBlocks {
  return blocks === defaultBlocks ? trackedDefaultBlocks : addTracking(blocks);
}
