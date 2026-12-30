import { watch } from './core.js';
import { collectReads } from './tracker.js';

/**
 * Runs `fn`, and runs it again after each change of the state that it read. For a
 * write in a `batch`, an effect or a callback of `subscribe`, that is after the
 * `batch` or the callbacks that are running. Returns a function that stops it and
 * calls `cleanup`.
 *
 * It tracks only the state created with `proxy`, `proxyMap` and `proxySet` from
 * `valtio-reactive`, or with `unstable_reactiveEnhancer`. Its own writes don't run
 * it again, unless they change a computed property that it read.
 *
 * It throws if the first run does. An error in a later run is reported as one in
 * a callback of `subscribe` is.
 *
 * @example
 * const dispose = effect(() => console.log(state.count));
 */
export function effect(fn: () => void, cleanup?: () => void): () => void {
  const unwatch = watch(fn);
  return () => {
    unwatch();
    if (cleanup) {
      collectReads(undefined, cleanup);
    }
  };
}
