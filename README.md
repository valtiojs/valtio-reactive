# valtio-reactive

[![CI](https://img.shields.io/github/actions/workflow/status/valtiojs/valtio-reactive/ci.yml?branch=main)](https://github.com/valtiojs/valtio-reactive/actions?query=workflow%3ACI)
[![npm](https://img.shields.io/npm/v/valtio-reactive)](https://www.npmjs.com/package/valtio-reactive)
[![size](https://img.shields.io/bundlephobia/minzip/valtio-reactive)](https://bundlephobia.com/result?p=valtio-reactive)
[![discord](https://img.shields.io/discord/627656437971288081)](https://discord.gg/MrQdmzd)

Reactive primitives for [valtio](https://github.com/pmndrs/valtio) — adds, `computed`, `effect`, and `batch` to enable fine-grained reactivity outside of React.

## Motivation

`valtio`'s reactive capabilities are primarily designed for React via `useSnapshot` and only has limited support for computed values. `valtio-reactive` was made to fill those gaps while keeping `valtio` lean and fast.

- Run side effects when specific properties change (not just any change)
- Create derived/computed state that automatically updates
- Batch multiple updates into a single reaction

See the [original discussion](https://github.com/pmndrs/valtio/discussions/949) for more context.

## Installation

The version to install depends on your version of Valtio:

| Valtio | valtio-reactive | Install                                    |
| ------ | --------------- | ------------------------------------------ |
| v3     | 0.3             | `npm install valtio valtio-reactive`       |
| v2     | 0.2             | `npm install valtio@2 valtio-reactive@0.2` |

This README is for 0.3, which is ESM only as Valtio v3 is. For 0.2, see [its README](https://github.com/valtiojs/valtio-reactive/blob/v0.2.1/README.md).

To move from 0.2 to 0.3, import `proxy`, `proxyMap` and `proxySet` from `valtio-reactive` instead of `valtio` and `valtio/utils`, for the state that `effect` and `computed` read. See the [release notes](https://github.com/valtiojs/valtio-reactive/releases/tag/v0.3.0) for the other changes.

## API

### `proxy(obj)`, `proxyMap(entries)`, `proxySet(values)`

`effect` and `computed` track only the state created with `proxy`, `proxyMap` and `proxySet` from `valtio-reactive`, or with [`unstable_reactiveEnhancer`](#unstable_reactiveenhancer). These functions take the same arguments as those of `valtio`, and return proxies that work the same way with `useSnapshot`, `subscribe`, `snapshot` and Valtio's other functions.

```ts
import { effect, proxy } from 'valtio-reactive';

const state = proxy({ count: 0 });
effect(() => console.log(state.count));
```

These aren't tracked:

- A proxy created with `proxy` from `valtio` without `unstable_reactiveEnhancer`. In development, an effect that reads no tracked state warns. If such a proxy is stored in tracked state, an effect that reads it runs for every change in it.
- A proxy created with `unstable_deepProxy` without `unstable_reactiveEnhancer`.
- What an effect reads of a snapshot. With `snapshot(state.user)`, it re-runs for any change in `state.user`, unless it also reads or writes the properties of `state.user` itself. `snapshot(state)` tracks nothing.
- The values in the result of `Object.getOwnPropertyDescriptors`. Read the properties instead.
- A set returned by a method of a `proxySet`, such as `union`. Pass it to `proxySet` to track it.

---

### `unstable_reactiveEnhancer`

The enhancer that makes `effect` and `computed` track the reads of a proxy. Use it to combine valtio-reactive with other libraries that have enhancers. Pass it with theirs to the functions of `valtio`:

```ts
import { proxy } from 'valtio';
import { proxyMap } from 'valtio/utils';
import { effect, unstable_reactiveEnhancer } from 'valtio-reactive';
import { otherEnhancer } from 'other-library';

const options = {
  unstable_enhancers: [unstable_reactiveEnhancer, otherEnhancer],
};
const state = proxy({ count: 0 }, options);
const map = proxyMap([['key', 'value']], options);

effect(() => console.log(state.count, map.get('key')));
```

- Put it first, so that it sees what the other enhancers return, and what their building blocks read isn't tracked as read by the effect. In another order, an effect can miss changes or run too often.
- An object keeps the enhancers of its first proxy. A plain object that is assigned to a proxy later gets those of that proxy.
- `proxy`, `proxyMap` and `proxySet` from `valtio-reactive` take `unstable_enhancers` too, and put `unstable_reactiveEnhancer` before them.

Like Valtio's enhancers, it is unstable, so it can change in any release.

---

### `effect(fn, cleanup?): Dispose`

This runs the first function (`fn`) immediately and re-runs it whenever any of the properties that are accessed in that function change. Only the properties are actually read during execution are tracked — changes to unread properties won't trigger re-runs. It returns a `dispose` function that will run the cleanup function when called.

```ts
import { effect, proxy } from 'valtio-reactive';

const state = proxy({
  count: 0,
  unrelated: 'hello',
  user: {
    settings: {
      theme: 'light', //
    },
    name: 'Bob',
  },
});

const dispose = effect(
  () => {
    console.log('count is: ', state.count);
    console.log('theme is: ', state.user.settings.theme);
  },
  () => {
    // optional cleanup function
    console.log('cleaning up');
  },
);
// immediately logs:
// "count is: 0"
// "theme is: light'
state.count++;
// logs:
// "count is: 1"
// "theme is: light"
state.unrelated = 'world'; // nothing happens when this property is changed because it wasn't accessed
state.user.name = 'Robert'; // nothing happens

state.user.settings.theme = 'dark';
// logs:
// "count is: 1"
// "theme is: dark"

dispose();
// logs "cleaning up"
```

An effect keeps the state that it reads in memory until you dispose it.

If an effect reads an object from the state and passes it on without reading or writing its properties, as in `save(state.user)`, it re-runs for any change in that object. Otherwise, it re-runs only for the properties that it read, so `save(state)` tracks nothing.

#### Writing state in an effect

- An effect isn't re-run by its own writes, so `state.count++` in an effect doesn't loop. What an effect created in it writes at first counts as its own writes too.
- What a write triggers runs after the effect returns, also for a write in `batch`. If the effect reads a computed property that its write changes, it gets the old value first, and then re-runs with the new one.
- Effects that write what each other reads can loop. After 10,000 runs, and 10 more for each effect and computed property that existed at the start, this stops with an error, and the effects and computed properties that are still waiting don't run. A loop that goes through a callback of `subscribe` doesn't stop.
- Some writes read too. `push` reads the array, so two effects that push to one array loop. Adding an entry to a `proxyMap` or a `proxySet` reads its size and whether the entry exists, so if you delete the entry, the effect re-runs and adds it back. Writing a property that has a getter runs the getter.
- If an effect writes an object to a property that it read, that object is tracked too, unless the property has a setter. An object that it only adds, such as an item that it pushes or a new entry of a `proxyMap`, isn't tracked until a later run reads it.
- A write through a setter counts as a write of that property too, so effects can run twice. Use `batch` to run them once.

#### Errors in an effect

If the first run throws, `effect` throws the error, and doesn't run `fn` again.

An error in a later run doesn't stop the write that triggered it. As for a callback of Valtio's `subscribe`, it is reported as an uncaught error, or thrown from `batch` in an `AggregateError` if the write is in one. The effect re-runs at the next change of what it read. This applies to the functions of `computed` too, and the property keeps its old value until then.

---

### `batch(fn): T`

Batches multiple state changes so that effects only react once after all changes complete. Returns the value returned by `fn`. It is `batch` from `valtio`.

```ts
import { batch, effect, proxy } from 'valtio-reactive';

const state = proxy({ count: 0 });

effect(() => {
  console.log('count:', state.count);
});
// Logs: "count: 0"

batch(() => {
  state.count++;
  state.count++;
  state.count++;
});
// Logs: "count: 3" (only once, not three times)
```

---

### `computed(obj): T`

Creates a proxy object with computed/derived properties. Each property is defined as a getter function that automatically re-runs when its dependencies change.

```ts
import { computed, proxy } from 'valtio-reactive';

const state = proxy({ count: 1 });

const derived = computed({
  double: () => state.count * 2,
  quadruple: () => state.count * 4,
});

console.log(derived.double); // 2
console.log(derived.quadruple); // 4

state.count = 5;

console.log(derived.double); // 10
console.log(derived.quadruple); // 20
```

The returned object is itself a proxy, so you can use it with `effect`, `useSnapshot`, or any other `valtio` utility.

Computed properties are updated when Valtio delivers a write. For a write in a `batch`, an effect or a `subscribe` callback, that is after the `batch` or the callbacks that are running, so until then they have their old values. They are updated before the callbacks of `subscribe` that the writes trigger. Only if the first write is to a proxy from `valtio` that isn't tracked, those can see the old values.

<details>
<summary> Note: Specific behavior <code>computed()</code> when mutating proxied array </summary>

When a `computed()` getter depends on a proxied array, in-place mutations like `splice`/`shift`/`pop` can briefly expose `empty`/`undefined` during the same tick. If you iterate the array with `for of`/`find`/`findIndex` , etc. in `computed()`, wrap these mutations in `batch(() => ...)` to keep derived reads consistent.

```ts
import { computed, batch, proxy } from 'valtio-reactive';

const selectedId = 1;
const state = proxy({ list: [{ id: 1 }, { id: 2 }, { id: 3 }] });

const derived = computed({
  selected: () => state.list.find((item) => item.id === selectedId),
});

console.log(derived.selected); // {id: 1}

// Bad: the getter runs in the middle of the splice, and its error is reported as uncaught:
// "TypeError: Cannot read properties of undefined (reading 'id')"
state.list.splice(0, 1);

// Good
batch(() => state.list.splice(0, 1));

console.log(derived.selected); // undefined
```

</details>

#### Limitation: `computed` can't be disposed

There is no way to stop a computed property. It keeps updating, and keeps the state that it reads in memory, even when nothing uses it anymore. So use `computed` for state that lives as long as the app, and don't call it for each component or item. Otherwise, use `effect`, and dispose it when you are done:

```ts
import { effect, proxy } from 'valtio-reactive';

const state = proxy({ count: 1 });
const derived = proxy({ double: 0 });
const dispose = effect(() => {
  derived.double = state.count * 2;
});

// when you are done
dispose();
```

---

## Usage with React

While these primitives are framework-agnostic, they integrate seamlessly with `valtio`'s React bindings:

```tsx
import { useSnapshot } from 'valtio';
import { effect, computed, proxy } from 'valtio-reactive';

const state = proxy({ count: 0 });

// Computed values work with useSnapshot
const derived = computed({
  double: () => state.count * 2,
});

// Side effects outside of React
effect(() => {
  console.log('Count changed:', state.count);
});

function Counter() {
  const snap = useSnapshot(state);
  const derivedSnap = useSnapshot(derived);

  return (
    <div>
      <p>Count: {snap.count}</p>
      <p>Double: {derivedSnap.double}</p>
      <button onClick={() => state.count++}>+1</button>
    </div>
  );
}
```

---

## TypeScript

All exports are fully typed. The `computed` function infers types from your getter functions:

```ts
const state = proxy({ count: 1, name: 'test' });

const derived = computed({
  double: () => state.count * 2, // inferred as number
  message: () => `Hello ${state.name}`, // inferred as string
});

derived.double; // number
derived.message; // string
```

## License

MIT
