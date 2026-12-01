import { labels } from '@runeditrun/rer/local-installer';

// The CLI still needs to close its temporary app and save setup answers after
// this step. Let the outer command announce readiness after those finish.
export function preparationLifecycle(lifecycle) {
  return {
    ...lifecycle,
    run(root, input, store, onApp, signal, options = {}) {
      if (options.verb !== 'setup') return lifecycle.run(root, input, store, onApp, signal, options);
      const setupStore = Object.create(store);
      setupStore.step = label => store.step(label === labels.complete
        ? 'Finalizing local setup'
        : label);
      return lifecycle.run(root, input, setupStore, onApp, signal, options);
    },
  };
}
