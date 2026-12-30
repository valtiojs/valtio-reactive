# Change Log

## [Unreleased]

### Added

- `proxy`, `proxyMap` and `proxySet`, whose state `effect` and `computed` track
- `unstable_reactiveEnhancer`, the enhancer of these, to combine with the enhancers of other libraries
- Track `Object.keys`, `Object.hasOwn` and the `in` operator

### Changed

- **Breaking:** require valtio v3
- **Breaking:** `effect` and `computed` no longer track state created with `proxy`, `proxyMap` or `proxySet` from `valtio`, unless it has `unstable_reactiveEnhancer`
- **Breaking:** ESM only
- **Breaking:** an error in an effect or a computed property is no longer thrown from the write that triggered it, and `batch` throws it in an `AggregateError`
- **Breaking:** what is written in an effect or a `subscribe` callback triggers effects and computed properties only after the callbacks that are running
- **Breaking:** a function of `computed` can't return a snapshot of an object or an array, unless it is marked with `ref`, as valtio v3 doesn't take it into a proxy
- `batch` is the one from `valtio`, so an inner `batch` waits for the outer one
- An effect isn't re-run by its own writes, and an object whose properties it writes isn't tracked as a whole
- An effect isn't re-run for what an effect created in it reads
- A write through a setter counts as a write of that property too, so an effect that reads it can run twice
- An effect or a computed property whose first run throws isn't re-run
- An effect is re-run after a `batch` that changes a value and sets it back
- Effects and computed properties that keep running each other stop with an error
- `computed` stops updating the other properties if one of its functions throws at first
- An effect keeps the state that it reads in memory until it is disposed, and a computed property always does

## [0.2.1] - 2026-12-25

### Changed

- Limit valtio peer dependency to v2 #11

## [0.2.0] - 2026-01-14

### Changed

- fix(core): fixed subscribeProxies function #5
- fix: removed watch from export #7

## [0.1.2] - 2025-03-10

### Changed

- fix: watch for structural changes on objects and arrays #3

## [0.1.1] - 2024-11-22

### Changed

- fix: sync effect by default #1

## [0.1.0] - 2024-11-22

### Added

- Initial release
