import { afterEach, expect, it, vi } from 'vitest';
import { proxy as valtioProxy } from 'valtio';
import { proxy } from 'valtio-reactive';

afterEach(() => {
  vi.restoreAllMocks();
});

// In a file of its own, since no other proxy can be tracked before it.
it('should warn if the first object already has a proxy from valtio', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const obj = { count: 0 };
  valtioProxy(obj);
  proxy(obj);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('already has a proxy from valtio'),
  );
});
