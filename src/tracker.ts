import type {
  Unstable_BuildingBlocks as BuildingBlocks,
  Unstable_Enhancer as Enhancer,
  Unstable_GlobalState as GlobalState,
  Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';

import { scheduleFlush } from './queue.js';

type Key = string | symbol;

// For a key whose descriptor or presence was read, but not its value.
export const onlyPresence: unique symbol = Symbol();

// For the own keys if only sealing the object read them.
export const readToSeal: unique symbol = Symbol();

// With the state of the proxy that a read returned, except that of a child, which
// the effect can replace.
type KeyReads = Map<
  Key,
  ProxyState | typeof onlyPresence | typeof readToSeal | undefined
>;

// A proxy only written to has no keys.
export type Reads = Map<ProxyState, KeyReads>;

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

const isAccessor = (target: object, key: Key): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(target, key);
  return !desc || !('value' in desc);
};

// Valtio also has a child for what a setter took, which it may not have stored.
export const getStoredChild = (
  { target, children }: ProxyState,
  key: Key,
): ProxyState | undefined => {
  const child = children.get(key)?.[0];
  return child && !isAccessor(target, key) ? child : undefined;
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
const pauseReads = (blocks: BuildingBlocks): BuildingBlocks => ({
  ...blocks,
  ...Object.fromEntries(
    Object.entries(blocks).map(([name, block]) => [
      name,
      typeof block === 'function'
        ? function (this: unknown, ...args: unknown[]) {
            return collectReads(undefined, () =>
              (block as Block).apply(this, args),
            );
          }
        : block,
    ]),
  ),
});

const trackedProxies = new WeakSet<object>();

export const isTracked = (proxyObject: object): boolean =>
  trackedProxies.has(proxyObject);

const addTracking = (
  blocks: BuildingBlocks,
  { ownKeysKey, proxyStates, targetStates }: GlobalState,
): BuildingBlocks => {
  // Another object can inherit from the proxy and be the receiver of its traps, so
  // the target tells which proxy it is.
  const ensureValues = (target: object): KeyReads | undefined => {
    if (!currentReads) {
      return undefined;
    }
    const proxyState = targetStates.get(target);
    // Creating a proxy writes to it, which isn't a write of the effect.
    if (!proxyState || proxyState.initializing) {
      return undefined;
    }
    let values = currentReads.get(proxyState);
    if (!values) {
      currentReads.set(proxyState, (values = new Map()));
    }
    return values;
  };
  const recordValue = (target: object, key: Key, value: unknown) => {
    const values = ensureValues(target);
    if (values) {
      const valueState = proxyStates.get(value as object);
      const child = getStoredChild(targetStates.get(target)!, key);
      // The child that is there after the run is used instead.
      values.set(key, valueState === child ? undefined : valueState);
    }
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
      const isSealing =
        !Object.isExtensible(target) && !Object.isSealed(target);
      values.set(ownKeysKey, isSealing ? readToSeal : undefined);
    }
  };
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
  return Object.freeze<BuildingBlocks>({
    ...blocks,
    handler,
    createProxy: (buildingBlocks, target) => {
      const proxyObject = blocks.createProxy(buildingBlocks, target);
      trackedProxies.add(proxyObject);
      return proxyObject;
    },
    notifyUpdate: (buildingBlocks, proxyState, keys) => {
      // First, so that the callbacks of `subscribe` see the new computed properties.
      scheduleFlush();
      blocks.notifyUpdate(buildingBlocks, proxyState, keys);
    },
  });
};

let sharedBlocks: BuildingBlocks | undefined;

// For a proxy without another enhancer. The blocks are always those of valtio, so
// there is nothing to pause, and all these proxies share the result.
export const trackReadsAlone: Enhancer = (blocks, state) =>
  (sharedBlocks ||= addTracking(blocks, state));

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
export function trackReads(
  blocks: BuildingBlocks,
  state: GlobalState,
): BuildingBlocks {
  return addTracking(pauseReads(blocks), state);
}
