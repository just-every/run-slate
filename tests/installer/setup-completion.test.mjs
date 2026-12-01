import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labels } from '@runeditrun/rer/local-installer';
import { preparationLifecycle } from '../../scripts/installer/setup-completion.mjs';

test('explicit setup reports finalization while leaving the browser installer completion label intact', async () => {
  const run = preparationLifecycle({
    async run(_root, _input, store) {
      await store.step('Claiming the first owner');
      await store.step(labels.complete);
    },
  }).run;
  for (const [verb, expected] of [['setup', 'Finalizing local setup'], ['installer', labels.complete]]) {
    const steps = [];
    const store = { step: step => steps.push(step) };
    await run('.', {}, store, () => {}, new AbortController().signal, { verb });
    assert.deepEqual(steps, ['Claiming the first owner', expected]);
  }
});
