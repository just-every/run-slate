import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import { searchFixture } from './route-fixture';

test('card search preserves the page filter and keeps identical pages and cards separately discoverable', async () => {
  const { find, mutate } = await searchFixture(env.DB);
  const text = 'Cardneedle the dispatch procedure tracks the final responder and the full checklist';
  const create = async (title: string, pageKind: 'page' | 'card') => {
    const created = await mutate('/pages', {
      operationKey: crypto.randomUUID(), containerId: 'c', title, pageKind,
      blocks: [{ id: crypto.randomUUID(), blockType: 'paragraph', treePosition: 'a', content: { text: [{ text }] } }],
    });
    expect(created.status).toBe(200);
    return created.data.value;
  };
  const page = await create('Dispatch reference', 'page');
  const card = await create('How do we dispatch?', 'card');
  const results = await find('Cardneedle', 'reader', { kind: 'page' });
  expect(results.status).toBe(200);
  expect(results.data.total).toBe(2);
  expect(results.data.facets.kind).toEqual({ page: 2 });
  expect(results.data.items.find((item: { id: string }) => item.id === card.pageId)).toMatchObject({
    pageKind: 'card', trust: { state: 'unverified' },
  });
  expect(results.data.items.find((item: { id: string }) => item.id === page.pageId)).not.toHaveProperty('pageKind');
  const edit = await mutate(`/pages/${card.pageId}`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: card.revisionId, properties: { ownerMemberId: null },
  }, 'PATCH');
  expect(edit.status).toBe(400);
  expect(edit.data.code).toBe('INVALID_OWNER');
});
