import { proxy, subscribe } from 'valtio/vanilla';

export type Watcher = {
  id: number;
  isComputed: boolean;
  queued: boolean;
  stopped: boolean;
  pass: number;
  run: () => void;
};

// A binary heap, so the first one is at the root.
const queue: Watcher[] = [];
let scheduled = false;

// A pass runs the effects by id. One that is queued after its turn waits for the
// next pass, so that it runs once for all the effects before it.
let currentPass = 0;
let lastEffectId = 0;

export let lastId = 0;
let watcherCount = 0;

export const createWatcher = (
  run: () => void,
  isComputed: boolean,
): Watcher => {
  ++watcherCount;
  return {
    id: ++lastId,
    isComputed,
    queued: false,
    stopped: false,
    pass: 0,
    run,
  };
};

export const stopWatcher = (watcher: Watcher) => {
  watcher.stopped = true;
  --watcherCount;
};

// By id, since a watcher can use what those created before it make. Computed
// properties go first, so that no effect sees an old one.
const isBefore = (a: Watcher, b: Watcher): boolean =>
  a.isComputed === b.isComputed
    ? a.pass < b.pass || (a.pass === b.pass && a.id < b.id)
    : a.isComputed;

const push = (watcher: Watcher) => {
  let index = queue.length;
  while (index) {
    const parentIndex = (index - 1) >> 1;
    const parent = queue[parentIndex]!;
    if (isBefore(parent, watcher)) {
      break;
    }
    queue[index] = parent;
    index = parentIndex;
  }
  queue[index] = watcher;
};

const pop = (): Watcher => {
  const first = queue[0]!;
  const last = queue.pop()!;
  const { length } = queue;
  if (length) {
    let index = 0;
    let childIndex = 1;
    while (childIndex < length) {
      const right = queue[childIndex + 1];
      if (right && isBefore(right, queue[childIndex]!)) {
        childIndex++;
      }
      const child = queue[childIndex]!;
      if (isBefore(last, child)) {
        break;
      }
      queue[index] = child;
      index = childIndex;
      childIndex = index * 2 + 1;
    }
    queue[index] = last;
  }
  return first;
};

// In a subscription of its own, so that valtio reports each error by itself.
const throwInDelivery = (error: unknown) => {
  const failure = proxy({ count: 0 });
  const unsubscribe = subscribe(failure, () => {
    unsubscribe();
    throw error;
  });
  failure.count++;
};

const flush = () => {
  scheduled = false;
  // Far more than a long chain or many effects take, so it is likely a loop.
  const maxRuns = 10_000 + watcherCount * 10;
  let runs = 0;
  while (queue.length) {
    const watcher = pop();
    watcher.queued = false;
    if (watcher.stopped || ++runs > maxRuns) {
      continue;
    }
    if (!watcher.isComputed) {
      currentPass = watcher.pass;
      lastEffectId = watcher.id;
    }
    try {
      watcher.run();
    } catch (error) {
      throwInDelivery(error);
    }
  }
  if (runs > maxRuns) {
    throwInDelivery(
      new Error(
        'Effects or computed properties keep running each other. Check for ones that change what each other reads.',
      ),
    );
  }
  currentPass = lastEffectId = 0;
};

// A write to it puts `flush` in line with the other callbacks of `subscribe`.
const signal = proxy({ count: 0 });
subscribe(signal, flush);

export const scheduleFlush = () => {
  if (!scheduled) {
    scheduled = true;
    signal.count++;
  }
};

export const enqueue = (watcher: Watcher) => {
  if (watcher.queued) {
    return;
  }
  watcher.queued = true;
  watcher.pass =
    watcher.isComputed || watcher.id > lastEffectId
      ? currentPass
      : currentPass + 1;
  push(watcher);
  // For a write to a proxy from valtio, which isn't tracked.
  scheduleFlush();
};
