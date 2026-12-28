import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { proxy as valtioProxy, subscribe, useSnapshot } from 'valtio';
import { batch, computed, proxy } from 'valtio-reactive';

describe('computed', () => {
  it('should update when the state changes', () => {
    const state = proxy({ count: 1 });
    const derived = computed({ double: () => state.count * 2 });
    const chained = computed({ quadruple: () => derived.double * 2 });
    expect([derived.double, chained.quadruple]).toEqual([2, 4]);
    state.count = 5;
    expect([derived.double, chained.quadruple]).toEqual([10, 20]);
  });

  it('should update once after the computed properties that it reads', () => {
    const state = proxy({ count: 1, extra: 1 });
    const derived = computed({ double: () => state.count * 2 });
    const getTotal = vi.fn(() => derived.double + state.extra);
    const chained = computed({ total: getTotal });
    batch(() => {
      state.extra = 2;
      state.count = 2;
    });
    expect(chained.total).toBe(6);
    expect(getTotal).toHaveBeenCalledTimes(2);
  });

  it('should update before a subscriber runs', () => {
    const state = proxy({ count: 1 });
    const seen: number[][] = [];
    const derived = computed({ double: () => state.count * 2 });
    subscribe(state, () => seen.push([state.count, derived.double]), {
      keys: ['count'],
    });
    state.count = 2;
    state.count = 3;
    expect(seen).toEqual([
      [2, 4],
      [3, 6],
    ]);
  });

  it('should update before a subscriber of a proxy from valtio runs', () => {
    const nested = valtioProxy({ count: 1 });
    const other = valtioProxy({ count: 0 });
    const state = proxy({ nested });
    const seen: number[][] = [];
    const listener = () => seen.push([nested.count, derived.double]);
    subscribe(nested, listener);
    subscribe(other, listener);
    const derived = computed({ double: () => state.nested.count * 2 });
    nested.count = 2;
    batch(() => {
      other.count++;
      nested.count = 3;
    });
    expect(seen).toEqual([
      [2, 4],
      [3, 6],
      [3, 6],
    ]);
  });

  it('should stop updating if one of its functions throws at first', () => {
    const state = proxy({ count: 1 });
    const getCount = vi.fn(() => state.count);
    const create = () =>
      computed({
        count: getCount,
        fails: () => {
          throw new Error('fails');
        },
      });
    expect(create).toThrow('fails');
    state.count++;
    expect(getCount).toHaveBeenCalledTimes(1);
  });

  it('should stay consistent while an array changes in a batch', () => {
    const state = proxy({ list: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const derived = computed({
      selected: () => state.list.find((item) => item.id === 1),
    });
    expect(derived.selected).toEqual({ id: 1 });
    batch(() => state.list.splice(0, 1));
    expect(derived.selected).toBe(undefined);
    expect(state.list).toEqual([{ id: 2 }, { id: 3 }]);
  });

  it('should re-render a component only when its value changes', async () => {
    const state = proxy({ count: 1, other: 0 });
    const derived = computed({ double: () => state.count * 2 });
    let renders = 0;
    const Double = () => {
      const tracked = useSnapshot(derived);
      renders++;
      return <p>double: {tracked.double}</p>;
    };
    render(<Double />);
    await act(async () => {
      state.count = 4;
    });
    await act(async () => {
      state.other++;
    });
    expect(screen.getByText('double: 8')).toBeInTheDocument();
    expect(renders).toBe(2);
  });
});
