import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  proxy as valtioProxy,
  ref,
  snapshot,
  type Unstable_Enhancer as Enhancer,
} from 'valtio';
import {
  proxyMap as valtioProxyMap,
  proxySet as valtioProxySet,
} from 'valtio/utils';
import {
  batch,
  computed,
  effect,
  proxy,
  proxyMap,
  proxySet,
  unstable_reactiveEnhancer as reactiveEnhancer,
} from 'valtio-reactive';

const collect = <T>(fn: () => T) => {
  const results: T[] = [];
  const dispose = effect(() => {
    results.push(fn());
  });
  return { results, dispose };
};

describe('what an effect tracks', () => {
  it('should track keys being added and removed', () => {
    const state = proxy<Record<string, number>>({ a: 1 });
    const keys = collect(() => Object.keys(state).join());
    const hasB = collect(() => 'b' in state);
    state.a = 2;
    state.b = 1;
    delete state.b;
    expect(keys.results).toEqual(['a', 'a,b', 'a']);
    expect(hasB.results).toEqual([false, true, false]);
  });

  it('should not track what is in an object if it reads only its presence', () => {
    const state = proxy({ user: { name: 'Ann' } });
    const { results } = collect(() => 'user' in state);
    state.user.name = 'Bob';
    expect(results).toEqual([true]);
  });

  it('should track Object.hasOwn and reads through an inheriting object', () => {
    const state = proxy<Record<string, number>>({ a: 1 });
    const child = Object.create(state) as typeof state;
    const hasB = collect(() =>
      Object.prototype.hasOwnProperty.call(state, 'b'),
    );
    const inherited = collect(() => child.a);
    state.b = 1;
    state.a = 2;
    expect(hasB.results).toEqual([false, true]);
    expect(inherited.results).toEqual([1, 2]);
  });

  it('should track the own keys of an object that is not extensible', () => {
    const state = proxy<Record<string, number>>(
      Object.preventExtensions({ a: 1, b: 2 }),
    );
    const { results } = collect(() => Reflect.ownKeys(state).join());
    delete state.a;
    expect(results).toEqual(['a,b', 'b']);
  });

  it('should not track as a whole a sealed object whose keys it read', () => {
    const state = proxy({ form: Object.seal({ name: 'Ann' }) });
    const { results } = collect(() => Object.keys(state.form).join());
    state.form.name = 'Bob';
    expect(results).toEqual(['name']);
  });

  it('should track a property whose getter threw', () => {
    let count: number | undefined;
    const state = proxy({
      get count() {
        if (count === undefined) {
          throw new Error('not ready');
        }
        return count;
      },
      set count(value) {
        count = value;
      },
    });
    const { results } = collect(() => {
      try {
        return state.count;
      } catch {
        return 'not ready';
      }
    });
    count = 0;
    state.count = 1;
    expect(results).toEqual(['not ready', 1]);
  });

  it('should track what a setter reads, also its own property', () => {
    let count = 0;
    const state = proxy({
      get count() {
        return count;
      },
      set count(value) {
        count = this.count < value ? value : count;
      },
    });
    const fn = vi.fn(() => {
      state.count = 10;
    });
    effect(fn);
    state.count = 20;
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should track the presence that a setter reads of its own property', () => {
    const state = proxy<{ count?: number }>({
      set count(_: number) {
        void ('count' in this);
      },
    });
    const fn = vi.fn(() => {
      state.count = 1;
    });
    effect(fn);
    delete state.count;
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should track the presence of a property that it writes afterwards', () => {
    const state = proxy<{ count?: number }>({});
    const { results } = collect(() => {
      const hasCount = 'count' in state;
      state.count = 1;
      return hasCount;
    });
    delete state.count;
    expect(results).toEqual([false, false]);
  });

  it('should track what a getter reads', () => {
    const state = proxy({
      count: 1,
      other: 0,
      get doubled() {
        return this.count * 2;
      },
    });
    const { results } = collect(() => state.doubled);
    state.other++;
    state.count = 2;
    expect(results).toEqual([2, 4]);
  });

  it('should track only the entries read of a proxyMap and a proxySet', () => {
    const map = proxyMap([['a', 1]]);
    const set = proxySet(['a']);
    const value = collect(() => map.get('a'));
    const hasB = collect(() => set.has('b'));
    map.set('b', 2);
    map.set('a', 3);
    set.add('c');
    set.add('b');
    expect(value.results).toEqual([1, 3]);
    expect(hasB.results).toEqual([false, true]);
  });

  it('should run for any change of a nested proxy from valtio', () => {
    const state = proxy({ nested: valtioProxy({ count: 0, other: 0 }) });
    const { results } = collect(() => state.nested.count);
    state.nested.count++;
    state.nested.other++;
    expect(results).toEqual([0, 1, 1]);
  });

  it('should track an object whole if it reads only its presence too', () => {
    const state = proxy({ nested: { count: 0 } });
    const fn = vi.fn(() => {
      void state.nested;
      return 'nested' in state;
    });
    effect(fn);
    state.nested.count++;
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should not run for a change in a ref', () => {
    const state = proxy({ nested: ref(valtioProxy({ count: 0 })) });
    const fn = vi.fn(() => state.nested);
    effect(fn);
    state.nested.count++;
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should run for a change in an object that was marked with ref after it was stored', () => {
    const state = proxy({ user: { count: 0 } });
    ref(state.user);
    const { results } = collect(() => snapshot(state.user).count);
    state.user.count++;
    expect(results).toEqual([0, 1]);
  });

  it('should not track the key or the object that it only writes to', () => {
    const state = proxy<Record<'written' | 'deleted', Record<string, number>>>({
      written: { a: 0 },
      deleted: { a: 0 },
    });
    const fn = vi.fn(() => {
      state.written.a = 1;
      delete state.deleted.a;
    });
    effect(fn);
    state.written.a = 5;
    state.written.b = 5;
    state.deleted.a = 5;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(state).toEqual({ written: { a: 5, b: 5 }, deleted: { a: 5 } });
  });

  it('should track an object that it assigned and then uses whole', () => {
    const state = proxy<{ user?: { name: string } }>({});
    const { results } = collect(() => {
      state.user ??= { name: 'Ann' };
      return snapshot(state.user).name;
    });
    state.user!.name = 'Bob';
    expect(results).toEqual(['Ann', 'Bob']);
  });

  it('should track an object that it read and then replaced', () => {
    const state = proxy({ todos: [{ done: false }] });
    effect(() => {
      if (state.todos.some((todo) => todo.done)) {
        state.todos = state.todos.filter((todo) => !todo.done);
      }
    });
    state.todos.push({ done: true });
    expect(state.todos).toHaveLength(1);
    state.todos.push({ done: true });
    expect(state.todos).toHaveLength(1);
  });

  it.each<[string, (items: { done: boolean }[]) => void]>([
    ['delete', (items) => void delete items[0]],
    ['a shorter length', (items) => void (items.length = 0)],
    ['shift', (items) => void items.shift()],
  ])('should track an object that it wrote after %s', (_, remove) => {
    const state = proxy({ items: [{ done: true }] });
    const { results } = collect(() => {
      const { done } = state.items[0]!;
      if (done) {
        remove(state.items);
        state.items[0] = { done: false };
      }
      return done;
    });
    state.items[0]!.done = true;
    expect(results).toEqual([true, true]);
  });

  it('should track an object that an effect created in it wrote', () => {
    const state = proxy({ user: { name: ' Ann ' } });
    const { results } = collect(() => {
      const { name } = state.user;
      effect(() => {
        if (state.user.name !== state.user.name.trim()) {
          state.user = { name: state.user.name.trim() };
        }
      });
      return name;
    });
    state.user.name = 'Bob';
    expect(results).toEqual([' Ann ', 'Bob']);
  });

  it('should not track an object that it moved elsewhere', () => {
    const state = proxy({
      waiting: [{ progress: 0 }, { progress: 0 }],
      running: [] as { progress: number }[],
    });
    effect(() => {
      if (state.waiting.length) {
        state.running.push(state.waiting.shift()!);
      }
    });
    state.running[0]!.progress = 1;
    expect(state.running).toHaveLength(1);
  });

  it('should track an object that a getter returned, after writing the property', () => {
    let selected = proxy({ count: 0 });
    const state = proxy({
      get selected() {
        return selected;
      },
      set selected(value) {
        selected = value;
      },
    });
    const { results } = collect(() => {
      const current = state.selected;
      state.selected = current;
      return snapshot(current).count;
    });
    selected.count++;
    expect(results).toEqual([0, 1]);
  });

  it('should track what a getter returned, not what its setter took', () => {
    const state = proxy({
      users: { ann: { name: 'Ann', age: 20 }, bob: { name: 'Bob', age: 20 } },
      id: 'ann' as 'ann' | 'bob',
      get selected() {
        return this.users[this.id];
      },
      set selected(user) {
        this.id = user.name === 'Ann' ? 'ann' : 'bob';
      },
    });
    state.selected = state.users.bob;
    state.id = 'ann';
    const whole = collect(() => state.selected);
    const name = collect(() => state.selected.name);
    state.users.bob.age++;
    expect(whole.results).toHaveLength(1);
    state.users.ann.age++;
    expect(whole.results).toHaveLength(2);
    expect(name.results).toEqual(['Ann']);
  });

  it('should track an object that was marked with ref after a setter took it', () => {
    let selected = proxy({ count: 0 });
    const state = proxy({
      get selected() {
        return selected;
      },
      set selected(value) {
        selected = value;
      },
    });
    state.selected = proxy({ count: 1 });
    ref(state.selected);
    const { results } = collect(() => snapshot(state.selected).count);
    selected.count++;
    expect(results).toEqual([1, 2]);
  });

  it('should track an object if the setter refused to replace it', () => {
    let selected = { count: 0 };
    const state = proxy({
      get selected() {
        return selected;
      },
      set selected(value) {
        selected = value.count < 0 ? selected : value;
      },
    });
    const accepted = proxy({ count: 0 });
    state.selected = accepted;
    const { results } = collect(() => {
      const current = state.selected;
      state.selected = { count: -1 };
      return snapshot(current).count;
    });
    accepted.count++;
    expect(results).toEqual([0, 1]);
  });

  it('should track a proxyMap and a proxySet that it created', () => {
    const state = proxy<{ map?: Map<string, number>; set?: Set<string> }>({});
    const { results } = collect(() => {
      state.map ??= proxyMap();
      state.set ??= proxySet();
      return [snapshot(state.map).size, snapshot(state.set).size];
    });
    state.map!.set('a', 1);
    state.set!.add('a');
    expect(results).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  });

  it('should track what a setter reads', () => {
    const state = proxy({
      count: 0,
      max: 10,
      set limited(value: number) {
        this.count = Math.min(this.max, value);
      },
    });
    effect(() => {
      state.limited = 50;
    });
    state.max = 20;
    expect(state.count).toBe(20);
  });

  it('should not track what an inner effect reads', () => {
    const state = proxy({ count: 0, trigger: 0 });
    const inner = vi.fn(() => state.count);
    const outer = vi.fn(() => {
      effect(inner);
      void state.trigger;
    });
    effect(outer);
    state.count++;
    expect(inner).toHaveBeenCalledTimes(2);
    expect(outer).toHaveBeenCalledTimes(1);
    state.trigger++;
    expect(outer).toHaveBeenCalledTimes(2);
  });

  it('should keep other enhancers', () => {
    const doubleReads: Enhancer = (blocks) => ({
      ...blocks,
      handler: {
        ...blocks.handler,
        get: (target, key, receiver) =>
          Number(Reflect.get(target, key, receiver)) * 2,
      },
    });
    const state = proxy({ count: 1 }, { unstable_enhancers: [doubleReads] });
    const { results } = collect(() => state.count);
    state.count = 5;
    expect(results).toEqual([2, 10]);
  });

  it('should work with an enhancer that has no traps', () => {
    const removeTraps: Enhancer = (blocks) => ({ ...blocks, handler: {} });
    const state = proxy<{ count?: number }>(
      { count: 1 },
      { unstable_enhancers: [removeTraps] },
    );
    const { results } = collect(() => {
      state.count = 2;
      return state.count;
    });
    delete state.count;
    expect(results).toEqual([2]);
    expect(state).toEqual({});
  });
});

describe('unstable_reactiveEnhancer', () => {
  const setup = (isFirst: boolean) => {
    const recordChanges = vi.fn();
    const recorder: Enhancer = (blocks) => ({
      ...blocks,
      handler: {
        ...blocks.handler,
        get: (target, key, receiver) =>
          (blocks.handler.get || Reflect.get)(target, key, receiver),
      },
      notifyUpdate: (buildingBlocks, proxyState, keys) => {
        recordChanges(keys);
        blocks.notifyUpdate(buildingBlocks, proxyState, keys);
      },
    });
    const unstable_enhancers = isFirst
      ? [reactiveEnhancer, recorder]
      : [recorder, reactiveEnhancer];
    return { options: { unstable_enhancers }, recordChanges };
  };

  it.each([
    ['before', true],
    ['after', false],
  ])('should work %s another enhancer', (_, isFirst) => {
    const { options, recordChanges } = setup(isFirst);
    const state = valtioProxy({ user: { name: 'Ann' }, other: 0 }, options);
    const { results } = collect(() => state.user.name);
    state.other++;
    state.user = { name: 'Bob' };
    state.user.name = 'Cat';
    expect(results).toEqual(['Ann', 'Bob', 'Cat']);
    expect(recordChanges).toHaveBeenCalledWith(['other']);
    expect(recordChanges).toHaveBeenCalledWith(['name']);
  });

  it('should track a proxyMap and a proxySet that an effect created with it', () => {
    const { options } = setup(true);
    const state = valtioProxy<{
      map?: Map<string, number>;
      set?: Set<string>;
    }>({}, options);
    const { results } = collect(() => {
      state.map ??= valtioProxyMap(null, options);
      state.set ??= valtioProxySet(null, options);
      return [snapshot(state.map).size, snapshot(state.set).size];
    });
    state.map!.set('a', 1);
    state.set!.add('a');
    expect(results).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  });

  it('should use a handler that leaves a trap undefined', () => {
    const removeGet: Enhancer = (blocks) => ({
      ...blocks,
      handler: { ...blocks.handler, ...({ get: undefined } as object) },
    });
    const state = valtioProxy(
      { count: 0 },
      { unstable_enhancers: [reactiveEnhancer, removeGet] },
    );
    const { results } = collect(() => state.count);
    state.count++;
    expect(results).toEqual([0, 1]);
  });

  it('should use a handler that is a class instance', () => {
    const defined: (string | symbol)[] = [];
    class Handler implements ProxyHandler<object> {
      #handler: ProxyHandler<object>;
      #defined = defined;
      constructor(handler: ProxyHandler<object>) {
        this.#handler = handler;
      }
      set(target: object, key: string, value: unknown, receiver: unknown) {
        return this.#handler.set!(target, key, value, receiver);
      }
      defineProperty(target: object, key: string, desc: PropertyDescriptor) {
        this.#defined.push(key);
        return Reflect.defineProperty(target, key, desc);
      }
    }
    const useClass: Enhancer = (blocks) => ({
      ...blocks,
      handler: new Handler(blocks.handler),
    });
    const state = valtioProxy(
      { count: 0 },
      { unstable_enhancers: [reactiveEnhancer, useClass] },
    );
    const { results } = collect(() => state.count);
    state.count++;
    expect(results).toEqual([0, 1]);
    expect(snapshot(state)).toEqual({ count: 1 });
    expect(defined).toEqual(['count', 'count']);
  });

  it('should use a handler that is a function', () => {
    const useFunction: Enhancer = (blocks) => ({
      ...blocks,
      handler: Object.assign(() => {}, blocks.handler),
    });
    const state = valtioProxy(
      { count: 0 },
      { unstable_enhancers: [reactiveEnhancer, useFunction] },
    );
    const { results } = collect(() => state.count);
    state.count++;
    expect(results).toEqual([0, 1]);
    expect(snapshot(state)).toEqual({ count: 1 });
  });

  it('should get the handler once', () => {
    const getHandler = vi.fn();
    const useGetter: Enhancer = (blocks) => ({
      ...blocks,
      get handler() {
        getHandler();
        return blocks.handler;
      },
    });
    const state = valtioProxy(
      { count: 0 },
      { unstable_enhancers: [reactiveEnhancer, useGetter] },
    );
    const { results } = collect(() => state.count);
    state.count++;
    expect(results).toEqual([0, 1]);
    expect(getHandler).toHaveBeenCalledTimes(1);
  });

  it('should not track what the enhancer reads after a write', () => {
    const readAll: Enhancer = (blocks) => ({
      ...blocks,
      notifyUpdate: (buildingBlocks, proxyState, keys) => {
        blocks.notifyUpdate(buildingBlocks, proxyState, keys);
        JSON.stringify(proxyState.proxy);
      },
    });
    const state = valtioProxy(
      { count: 1, saved: 0, other: 0 },
      { unstable_enhancers: [reactiveEnhancer, readAll] },
    );
    const fn = vi.fn(() => {
      state.saved = state.count;
    });
    effect(fn);
    state.other++;
    expect(fn).toHaveBeenCalledTimes(1);
    state.count++;
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('should track a snapshot if the enhancer reads the object for it', () => {
    const readFirst: Enhancer = (blocks) =>
      Object.freeze({
        ...blocks,
        createSnapshot: (buildingBlocks, proxyState, version) => {
          Reflect.get(proxyState.proxy, 'name');
          return blocks.createSnapshot(buildingBlocks, proxyState, version);
        },
      });
    const state = valtioProxy<{ user: { name: string; age?: number } }>(
      { user: { name: 'Ann' } },
      { unstable_enhancers: [reactiveEnhancer, readFirst] },
    );
    const { results } = collect(() => snapshot(state.user));
    state.user.age = 20;
    expect(results).toEqual([{ name: 'Ann' }, { name: 'Ann', age: 20 }]);
  });

  it('should not track what the enhancer reads for a listener', () => {
    const debug = proxy({ added: 0, removed: 0 });
    const readDebug: Enhancer = (blocks) => ({
      ...blocks,
      addListener: (...args) => {
        void debug.added;
        const removeListener = blocks.addListener(...args);
        return () => {
          void debug.removed;
          removeListener();
        };
      },
    });
    const user = valtioProxy(
      { name: 'Ann' },
      { unstable_enhancers: [readDebug] },
    );
    const state = proxy({ count: 0, user });
    const { results } = collect(() => {
      effect(() => void state.user)();
      return state.count;
    });
    debug.added++;
    debug.removed++;
    expect(results).toEqual([0]);
  });

  it('should keep no listener if the enhancer throws for one', () => {
    let subscribedProxies: ReadonlySet<object> | undefined;
    const failToListen: Enhancer = (blocks, globalState) => {
      ({ subscribedProxies } = globalState);
      return {
        ...blocks,
        addListener: () => {
          throw new Error('no listener');
        },
      };
    };
    const state = proxy({ count: 0 });
    const failing = proxy({ count: 0 }, { unstable_enhancers: [failToListen] });
    expect(() =>
      effect(() => {
        void state.count;
        void failing.count;
      }),
    ).toThrow('no listener');
    expect(subscribedProxies!.has(state)).toBe(false);
  });

  it('should run once if the enhancer notifies outside the write', () => {
    const notifications: (() => void)[] = [];
    const deferNotifyUpdate: Enhancer = (blocks) => ({
      ...blocks,
      notifyUpdate: (...args) => {
        notifications.push(() => blocks.notifyUpdate(...args));
      },
    });
    const state = proxy(
      { count: 0 },
      { unstable_enhancers: [deferNotifyUpdate] },
    );
    const { results } = collect(() => state.count);
    state.count++;
    notifications.forEach((notify) => notify());
    expect(results).toEqual([0]);
    batch(() => {});
    expect(results).toEqual([0, 1]);
  });

  it('should call a block with its building blocks as `this`', () => {
    const onChange = vi.fn();
    const reportChanges: Enhancer = (blocks) => ({
      ...blocks,
      onChange,
      pushVersion(this: { onChange: () => void }, ...args) {
        this.onChange();
        blocks.pushVersion(...args);
      },
    });
    const state = valtioProxy(
      { count: 0 },
      { unstable_enhancers: [reactiveEnhancer, reportChanges] },
    );
    onChange.mockClear();
    state.count++;
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('should not let an enhancer change the other proxies', () => {
    const breakGet: Enhancer = (blocks) => {
      Object.assign(blocks.handler, { get: () => 'broken' });
      return blocks;
    };
    const breakBlocks: Enhancer = (blocks) =>
      Object.assign(blocks, { canProxy: () => false });
    const state = proxy({ name: 'Ann' });
    expect(() =>
      valtioProxy({}, { unstable_enhancers: [breakGet, reactiveEnhancer] }),
    ).toThrow(TypeError);
    expect(() =>
      valtioProxy({}, { unstable_enhancers: [breakBlocks, reactiveEnhancer] }),
    ).toThrow(TypeError);
    expect(state.name).toBe('Ann');
  });

  it('should work if the enhancer reads a proxy before valtio knows it', () => {
    const readFirst: Enhancer = (blocks) => ({
      ...blocks,
      newProxy: (buildingBlocks, target, handler) => {
        const proxyObject = blocks.newProxy(buildingBlocks, target, handler);
        Object.values(proxyObject);
        return proxyObject;
      },
    });
    // In this order, the enhancer reads through the traps that track.
    const options = { unstable_enhancers: [readFirst, reactiveEnhancer] };
    const state = proxy<{ user?: { name: string } }>({});
    const { results } = collect(() => {
      state.user ??= valtioProxy({ name: 'Ann' }, options);
      return state.user.name;
    });
    state.user!.name = 'Bob';
    expect(results).toEqual(['Ann', 'Bob']);
  });
});

describe('when an effect runs', () => {
  it('should run once for a write, after chained computed properties', () => {
    const state = proxy({ count: 1, other: 0 });
    const first = computed({
      value: () => {
        void state.other;
        return state.count * 10;
      },
    });
    const second = computed({ value: () => first.value * 10 });
    const { results } = collect(() => [state.count, second.value]);
    // Runs only the first one, so its listener is added after the others.
    state.other++;
    state.count = 2;
    expect(results).toEqual([
      [1, 100],
      [2, 200],
    ]);
  });

  it('should run before the effects created in it', () => {
    const state = proxy<{ user: { name: string } | null }>({
      user: { name: 'Ann' },
    });
    const names: string[] = [];
    let dispose: (() => void) | undefined;
    effect(() => {
      dispose?.();
      const { user } = state;
      dispose = user
        ? effect(() => {
            names.push(state.user!.name);
          })
        : undefined;
    });
    state.user = { name: 'Bob' };
    state.user = null;
    expect(names).toEqual(['Ann', 'Bob']);
  });

  it('should run once after many effects that it reads the results of', () => {
    const state = proxy({ factor: 1 });
    const rows = Array.from({ length: 150 }, () => proxy({ value: 1 }));
    const getSum = () => rows.reduce((sum, row) => sum + row.value, 0);
    const { results } = collect(getSum);
    const derived = computed({ sum: getSum });
    rows.forEach((row) =>
      effect(() => {
        row.value = state.factor;
      }),
    );
    batch(() => (state.factor = 2));
    expect(results).toEqual([150, 300]);
    expect(derived.sum).toBe(300);
  });

  it('should run once after a long chain of effects', () => {
    const rows = Array.from({ length: 150 }, () => proxy({ sum: 1 }));
    rows.slice(1).forEach((row, index) =>
      effect(() => {
        row.sum = rows[index]!.sum + 1;
      }),
    );
    const { results } = collect(() => rows[0]!.sum + rows[149]!.sum);
    rows[0]!.sum = 2;
    expect(results).toEqual([151, 153]);
  });

  it('should run in the order in which the effects were created', () => {
    const state = proxy(Array.from({ length: 50 }, () => 0));
    const order: number[] = [];
    state.forEach((_, index) =>
      effect(() => {
        if (state[index]) {
          order.push(index);
        }
      }),
    );
    batch(() => state.forEach((_, index) => (state[(index * 37) % 50] = 1)));
    expect(order).toEqual(Array.from({ length: 50 }, (_, index) => index));
  });

  it('should run each of very many effects', () => {
    const state = proxy({ count: 0 });
    const fn = vi.fn(() => state.count);
    const disposes = Array.from({ length: 12_000 }, () => effect(fn));
    batch(() => state.count++);
    expect(fn).toHaveBeenCalledTimes(24_000);
    disposes.forEach((dispose) => dispose());
  });

  it('should run a long chain of effects that were created in reverse', () => {
    const rows = Array.from({ length: 150 }, () => proxy({ value: 1 }));
    const { results } = collect(() =>
      rows.reduce((sum, row) => sum + row.value, 0),
    );
    rows.slice(1).forEach((row, index) =>
      effect(() => {
        rows[index]!.value = row.value;
      }),
    );
    rows[149]!.value = 2;
    expect(results[results.length - 1]).toBe(300);
  });

  it('should run a long chain of effects that were created in the same flush', () => {
    const state = proxy({ created: false });
    const rows = Array.from({ length: 150 }, () => proxy({ value: 1 }));
    effect(() => {
      if (state.created) {
        rows.slice(1).forEach((row, index) =>
          effect(() => {
            rows[index]!.value = row.value;
          }),
        );
        rows[149]!.value = 2;
      }
    });
    batch(() => (state.created = true));
    expect(rows[0]!.value).toBe(2);
  });

  it('should run as many times as two effects that take turns need', () => {
    const state = proxy({ waiting: 0, current: false, done: 0 });
    effect(() => {
      if (!state.current && state.waiting) {
        state.waiting--;
        state.current = true;
      }
    });
    effect(() => {
      if (state.current) {
        state.done++;
        state.current = false;
      }
    });
    batch(() => (state.waiting = 1000));
    expect(state.done).toBe(1000);
  });

  it('should run after a computed property that was created later', () => {
    const state = proxy({ count: 1 });
    const holder = proxy<{ derived?: { double: number } }>({});
    const { results } = collect(() => [state.count, holder.derived?.double]);
    holder.derived = computed({ double: () => state.count * 2 });
    state.count = 2;
    expect(results).toEqual([
      [1, undefined],
      [1, 2],
      [2, 4],
    ]);
  });

  it('should not see an old computed property after the write of another effect', () => {
    const state = proxy({ source: 1, copy: 1 });
    const derived = computed({ double: () => state.copy * 2 });
    effect(() => {
      state.copy = state.source;
    });
    const { results } = collect(() => [state.copy, derived.double]);
    state.source = 2;
    expect(results).toEqual([
      [1, 2],
      [2, 4],
    ]);
  });

  describe('a loop of effects', () => {
    const getErrors = (fn: () => void): unknown[] => {
      try {
        batch(fn);
      } catch (error) {
        return (error as { errors: unknown[] }).errors;
      }
      return [];
    };

    it('should stop with one error', () => {
      const state = proxy({ count: 0, trigger: 0 });
      const fn = vi.fn(() => {
        if (state.trigger) {
          state.count++;
        }
      });
      Array.from({ length: 5 }, () => effect(fn));
      const errors = getErrors(() => state.trigger++);
      expect(errors).toEqual([
        expect.objectContaining({
          message: expect.stringContaining('keep running each other'),
        }),
      ]);
    });

    it('should stop if it goes through new effects', () => {
      const state = proxy({ page: 0, loaded: 0 });
      let dispose: (() => void) | undefined;
      effect(() => {
        const { page } = state;
        dispose?.();
        dispose = effect(() => {
          if (page && state.loaded === page) {
            state.page = page + 1;
          }
        });
        state.loaded = page;
      });
      expect(getErrors(() => (state.page = 1))).toHaveLength(1);
    });

    it('should stop if each effect replaces itself', () => {
      const state = proxy({ count: 0 });
      const replaceOnChange = () => {
        let created = false;
        const dispose = effect(() => {
          void state.count;
          if (created) {
            dispose();
            replaceOnChange();
            state.count++;
          }
          created = true;
        });
      };
      replaceOnChange();
      expect(getErrors(() => state.count++)).toHaveLength(1);
    });

    it('should stop if it is one of computed properties', () => {
      const state = proxy({ count: 0, isLoop: false });
      const first: { value: number } = computed({
        value: () => (state.isLoop ? second.value + 1 : state.count),
      });
      const second = computed({ value: () => first.value + 1 });
      expect(getErrors(() => (state.isLoop = true))).toHaveLength(1);
    });
  });

  it('should run again if its write changes a computed property it read', () => {
    const state = proxy({ count: 1 });
    const derived = computed({ double: () => state.count * 2 });
    const { results } = collect(() => {
      const { double } = derived;
      if (double < 10) {
        state.count = 5;
      }
      return double;
    });
    expect(results).toEqual([2, 10]);
  });

  it('should not run again for its own write to a key it read', () => {
    const state = proxy({ count: 0, trigger: 0 });
    const fn = vi.fn(() => {
      void state.trigger;
      state.count++;
    });
    effect(fn);
    state.trigger++;
    expect(fn).toHaveBeenCalledTimes(2);
    expect(state.count).toBe(2);
  });

  it('should run again after it or a getter that it read threw', () => {
    const state = proxy({
      count: 1,
      get checked() {
        if (this.count === 2) {
          throw new Error('two');
        }
        return this.count;
      },
    });
    const first = collect(() => state.checked);
    const second = collect(() => state.checked * 10);
    let error: unknown;
    try {
      batch(() => (state.count = 2));
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({
      errors: [new Error('two'), new Error('two')],
    });
    state.count = 3;
    expect(first.results).toEqual([1, 3]);
    expect(second.results).toEqual([10, 30]);
  });

  it('should not run again if its first run threw', () => {
    const state = proxy({ count: 0 });
    const derived = computed({ double: () => state.count * 2 });
    const fn = vi.fn(() => {
      void derived.double;
      state.count++;
      throw new Error('first');
    });
    expect(() => effect(fn)).toThrow('first');
    state.count++;
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should not run after it is disposed, and run the cleanup', () => {
    const state = proxy({ count: 0 });
    const fn = vi.fn(() => state.count);
    const cleanup = vi.fn();
    const dispose = effect(fn, cleanup);
    batch(() => {
      state.count++;
      dispose();
    });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('should run in the order of creation, also if created after a write', () => {
    const state = proxy({ count: 0 });
    const order: number[] = [];
    const add = (id: number) =>
      effect(() => {
        void state.count;
        order.push(id);
      });
    [1, 2, 3].forEach(add);
    state.count++;
    add(4);
    order.length = 0;
    state.count++;
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it('should not count toward the limit of runs after it is disposed', () => {
    const state = proxy({ count: 0 });
    const fn = vi.fn(() => state.count);
    // More than the limit, which the effects of the other tests raise.
    const disposes = Array.from({ length: 30_000 }, () => effect(fn));
    batch(() => {
      state.count++;
      disposes.forEach((dispose) => dispose());
    });
    expect(fn).toHaveBeenCalledTimes(30_000);
  });

  it('should not track what the cleanup of another effect reads', () => {
    const state = proxy({ count: 0, other: 0 });
    let dispose: (() => void) | undefined;
    const { results } = collect(() => {
      dispose?.();
      dispose = effect(
        () => {},
        () => void state.other,
      );
      return state.count;
    });
    state.count++;
    state.other++;
    expect(results).toEqual([0, 1]);
  });

  it('should keep nothing for an error after it is reported', () => {
    let subscribedProxies: ReadonlySet<object> | undefined;
    const getGlobalState: Enhancer = (blocks, globalState) => {
      ({ subscribedProxies } = globalState);
      return blocks;
    };
    const state = proxy({ count: 0 }, { unstable_enhancers: [getGlobalState] });
    const dispose = effect(() => {
      if (state.count) {
        throw new Error('failed');
      }
    });
    const { size } = subscribedProxies!;
    expect(() => batch(() => state.count++)).toThrow();
    expect(subscribedProxies!.size).toBe(size);
    dispose();
  });

  it('should not run or keep its state after it is disposed while it runs', () => {
    let subscribedProxies: ReadonlySet<object> | undefined;
    const getGlobalState: Enhancer = (blocks, globalState) => {
      ({ subscribedProxies } = globalState);
      return blocks;
    };
    const state = proxy({ count: 0 }, { unstable_enhancers: [getGlobalState] });
    const fn = vi.fn(() => {
      if (state.count) {
        dispose();
      }
    });
    const dispose = effect(fn);
    expect(subscribedProxies!.has(state)).toBe(true);
    state.count++;
    expect(subscribedProxies!.has(state)).toBe(false);
    state.count++;
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('warnings for state that is not tracked', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should warn if an effect reads only a proxy from valtio', () => {
    const state = valtioProxy({ count: 0 });
    effect(() => void state.count);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('read no tracked state'),
    );
  });

  it('should warn if the object already has a proxy from valtio', () => {
    const obj = { count: 0 };
    valtioProxy(obj);
    proxy(obj);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('already has a proxy from valtio'),
    );
  });

  it('should not call the traps of other enhancers to find out', () => {
    const has = vi.fn(Reflect.has);
    const addTrap: Enhancer = (blocks) => ({
      ...blocks,
      handler: { ...blocks.handler, has },
    });
    proxy({ count: 0 }, { unstable_enhancers: [addTrap] });
    expect(has).not.toHaveBeenCalled();
  });

  it('should warn if the object is a proxy from valtio', () => {
    proxy(valtioProxy({ count: 0 }));
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('already has a proxy from valtio'),
    );
  });

  it('should not warn if the object has a proxy with unstable_reactiveEnhancer', () => {
    const replaceHandler: Enhancer = (blocks) => ({
      ...blocks,
      handler: { ...blocks.handler },
    });
    const obj = { count: 0 };
    valtioProxy(obj, {
      unstable_enhancers: [replaceHandler, reactiveEnhancer],
    });
    proxy(obj);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('should not warn if a proxy that failed to be created is created again', () => {
    const obj: { nested: object } = { nested: snapshot(proxy({ count: 0 })) };
    expect(() => proxy(obj)).toThrow('Cannot assign a Valtio snapshot');
    obj.nested = { count: 0 };
    proxy(obj);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('should not warn for tracked state', () => {
    const obj = { count: 0 };
    const state = proxy(obj);
    proxy(obj);
    effect(() => {
      effect(() => void state.count);
    });
    expect(console.warn).not.toHaveBeenCalled();
  });
});
