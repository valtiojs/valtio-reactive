import type {
  Unstable_BuildingBlocks as BuildingBlocks,
  Unstable_GlobalState as GlobalState,
  Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';

type Key = string | symbol;

// Valtio gives it to each enhancer, so it is there once a proxy is tracked.
export let globalState: GlobalState;

// The keys read of each proxy, with their values except the child proxies, which
// the effect can replace. One only written to has none.
export type Reads = Map<ProxyState, Map<Key, unknown>>;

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
  const proxyState = globalState.targetStates.get(target);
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

const recordValue = (target: object, key: Key, value: unknown) => {
  const values = ensureValues(target);
  if (values) {
    const child = getStoredChild(globalState.targetStates.get(target)!, key);
    // Without a value, the child that is there after the run is used.
    values.set(key, value === child?.proxy ? undefined : value);
  }
};

const recordPresence = (target: object, key: Key) => {
  const values = ensureValues(target);
  // Object.keys and a spread read each descriptor after the own keys.
  if (values && !values.has(globalState.ownKeysKey) && !values.has(key)) {
    values.set(key, onlyPresence);
  }
};

const recordOwnKeys = (target: object) => {
  const values = ensureValues(target);
  if (values) {
    const isSealing = !Object.isExtensible(target) && !Object.isSealed(target);
    values.set(globalState.ownKeysKey, isSealing ? readToSeal : undefined);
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
const pauseReads = (blocks: BuildingBlocks): BuildingBlocks =>
  Object.fromEntries(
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
  ) as BuildingBlocks;

// On the building blocks, which other enhancers copy.
const trackedKey = Symbol();

export const isTracked = (proxyObject: object): boolean =>
  !!globalState &&
  trackedKey in globalState.proxyStates.get(proxyObject)!.buildingBlocks;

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
    // Valtio freezes its own blocks, so others have those of an enhancer.
    ...(!Object.isFrozen(blocks) && pauseReads(blocks)),
    handler,
    [trackedKey]: true,
  };
  return Object.freeze(trackingBlocks);
};

// Most proxies have no other enhancer, so they share the result for the blocks
// of valtio.
const cache = new WeakMap<BuildingBlocks, BuildingBlocks>();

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
  globalState = state;
  let trackingBlocks = cache.get(blocks);
  if (!trackingBlocks) {
    cache.set(blocks, (trackingBlocks = addTracking(blocks)));
  }
  return trackingBlocks;
}
