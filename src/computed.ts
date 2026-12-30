import { watch } from './core.js';
import { proxy } from './proxy.js';

/**
 * Creates a proxy whose properties have the results of the functions in `obj`,
 * and are updated after each change of the state that they read. For a write in a
 * `batch`, an effect or a callback of `subscribe`, that is after the `batch` or the
 * callbacks that are running.
 *
 * It tracks only the state created with `proxy`, `proxyMap` and `proxySet` from
 * `valtio-reactive`, or with `unstable_reactiveEnhancer`. It never stops
 * updating, so use it for state that lives as long as the app.
 *
 * A function can't return a snapshot of an object or an array, unless it is
 * marked with `ref`. Return a copy of it instead.
 *
 * It throws if a function does at first. A later error is reported as one in a
 * callback of `subscribe` is, and the property keeps its value.
 *
 * @example
 * const derived = computed({ double: () => state.count * 2 });
 */
export function computed<T extends object>(obj: {
  [K in keyof T]: () => T[K];
}): T {
  const computedState = proxy({}) as T;
  const unwatches: (() => void)[] = [];
  try {
    for (const key in obj) {
      unwatches.push(
        watch(() => {
          computedState[key] = obj[key]();
        }, true),
      );
    }
  } catch (error) {
    unwatches.forEach((unwatch) => unwatch());
    throw error;
  }
  return computedState;
}
