import { proxy, type Unstable_Enhancer as Enhancer } from 'valtio/vanilla';

const enhancerArgs: Parameters<Enhancer>[] = [];

// Only an enhancer gets the blocks and the global state.
proxy(
  {},
  {
    unstable_enhancers: [
      (...args) => {
        enhancerArgs.push(args);
        return args[0];
      },
    ],
  },
);

export const [
  defaultBlocks,
  { batch: batchState, ownKeysKey, proxyStates, targetStates },
] = enhancerArgs[0]!;
