import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { blockText, editable, grant, ok, restrictedPage, typeAtEnd } from './two-people-support.mjs';

export async function liveCollaborationJourney({ origin }, { alice, bob }) {
  await ok(alice.context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Handover wiki', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const { pageId, blockIds: [blockId, removedId] } = await restrictedPage({ context: alice.context, origin }, 'Live handover', ['Handover', 'Follow-up']);
  const bobGrant = await grant(alice.context, origin, pageId, bob.id, 'edit');
  const pathname = `/api/pages/${pageId}/blocks/${blockId}`;
  const isEdit = request => request.method() === 'PATCH' && new URL(request.url()).pathname === pathname;
  const socketFor = page => page.waitForEvent('websocket', socket => new URL(socket.url()).pathname === `/api/collaboration/${pageId}/socket`);
  const history = () => ok(alice.context, origin, 'GET', `/api/revisions/${pageId}`);
  const document = () => ok(alice.context, origin, 'GET', `/api/pages/${pageId}`);
  const bobSocket = socketFor(bob.page);
  await Promise.all([alice, bob].map(({ page }) => page.goto(`${origin}/app/pages/${pageId}`, { waitUntil: 'networkidle' })));
  const initialHistory = await history();

  // Hold both independently typed edits before dispatch so they share a base revision.
  const proposals = [];
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const hold = async route => {
    proposals.push(route.request().postDataJSON());
    if (proposals.length === 2) release();
    await ready;
    await route.continue();
  };
  const writes = [alice, bob].map(({ page }) => page.waitForResponse(response => isEdit(response.request())));
  await Promise.all([alice, bob].map(({ page }) => page.route(`**${pathname}`, hold, { times: 1 })));
  await Promise.all([
    (async () => {
      await editable(alice.page, blockId).click();
      await alice.page.keyboard.press('Home');
      await alice.page.keyboard.insertText('Morning ');
    })(),
    typeAtEnd(bob.page, blockId, ' ready'),
  ]);
  const receipts = await Promise.all(writes);
  assert.deepEqual(receipts.map(response => response.status()), [200, 200]);
  assert.equal(proposals[0].expectedRevisionId, proposals[1].expectedRevisionId);
  const merged = 'Morning Handover ready';
  await Promise.all([alice, bob].map(({ page }) => expect(editable(page, blockId)).toHaveText(merged, { timeout: 1000 })));
  assert.equal((await history()).items.length, initialHistory.items.length + 2);

  // Commit Bob's next edit, then drop its response before his browser can acknowledge it.
  let dropped;
  const lost = new Promise(resolve => { dropped = resolve; });
  await bob.page.route(`**${pathname}`, async route => {
    const response = await route.fetch();
    const sent = route.request().postDataJSON();
    const receipt = await response.json();
    assert.equal(response.status(), 200);
    await bob.context.setOffline(true);
    await route.abort('internetdisconnected');
    dropped({ sent, receipt });
  }, { times: 1 });
  const firstSocket = await bobSocket;
  const disconnected = firstSocket.waitForEvent('close', { timeout: 5000 });
  await bob.page.keyboard.insertText(' once');
  const { sent, receipt } = await lost;
  await disconnected;
  await expect(blockText(bob.page, blockId).getByRole('status')).toContainText('Offline');
  await expect(editable(alice.page, blockId)).toHaveText(`${merged} once`);
  const newSocket = socketFor(bob.page);
  const replay = bob.page.waitForResponse(response => isEdit(response.request()));
  await bob.context.setOffline(false);
  const reconnected = await newSocket;
  const replayed = await replay;
  assert.equal(replayed.status(), 200);
  assert.deepEqual(replayed.request().postDataJSON(), sent);
  assert.deepEqual(await replayed.json(), receipt);
  await expect(bob.page.locator('.editor-save-status')).toHaveText('Saved');
  await expect(editable(bob.page, blockId)).toHaveText(`${merged} once`);
  assert.equal((await history()).items.length, initialHistory.items.length + 3);

  // Delete a paragraph while Bob's edit is pending, then restore just that draft.
  const removedPath = `/api/pages/${pageId}/blocks/${removedId}`;
  let stageRemoval;
  const removedWrite = new Promise(resolve => { stageRemoval = resolve; });
  await bob.page.route(`**${removedPath}`, route => { stageRemoval(route); }, { times: 1 });
  await typeAtEnd(bob.page, removedId, ' still needed');
  const pendingRemoval = await removedWrite;
  const beforeRemoval = await document();
  const [survivor] = beforeRemoval.blocks;
  const { id, blockType, content, parentBlockId, treePosition } = survivor;
  await ok(alice.context, origin, 'PUT', `/api/pages/${pageId}/blocks`, {
    operationKey: randomUUID(), expectedRevisionId: beforeRemoval.page.revisionId,
    blocks: [{ id, blockType, content, parentBlockId, treePosition }],
  });
  const removed = bob.page.waitForResponse(response => new URL(response.url()).pathname === removedPath);
  await pendingRemoval.continue();
  const rejected = await removed;
  assert.equal(rejected.status(), 409);
  assert.equal((await rejected.json()).code, 'BLOCK_REMOVED');
  await expect(editable(bob.page, removedId)).toHaveText('Follow-up still needed');
  assert.equal((await document()).blocks.some(block => block.id === removedId), false);
  const restorePath = `${removedPath}/restore`;
  const restored = bob.page.waitForResponse(response => new URL(response.url()).pathname === restorePath);
  await blockText(bob.page, removedId).getByRole('button', { name: 'Restore paragraph' }).click();
  const restoredResponse = await restored;
  assert.equal(restoredResponse.status(), 200);
  const restoreInput = restoredResponse.request().postDataJSON();
  assert.deepEqual(await ok(bob.context, origin, 'POST', restorePath, restoreInput), await restoredResponse.json());
  const restoredBlocks = (await document()).blocks;
  assert.deepEqual(restoredBlocks.find(block => block.id === blockId), survivor);
  assert.deepEqual(restoredBlocks.find(block => block.id === removedId).content.text, [{ text: 'Follow-up still needed' }]);
  const savedHistory = await history();
  assert.equal(savedHistory.items.length, initialHistory.items.length + 5);

  // Narrow access while Bob is typing and before that browser write can reach the server.
  const marker = ' local draft';
  let staged;
  const browserWrite = new Promise(resolve => { staged = resolve; });
  await bob.page.route(`**${pathname}`, route => { staged(route); }, { times: 1 });
  await typeAtEnd(bob.page, blockId, ' local');
  const unsent = await browserWrite;
  await bob.page.keyboard.insertText(' draft');
  await expect(blockText(bob.page, blockId).getByRole('status')).toHaveText('Saving');
  const closed = reconnected.waitForEvent('close', { timeout: 5000 });
  await grant(alice.context, origin, pageId, bob.id, 'view', { id: bobGrant.value.id });
  await closed;
  await expect(editable(bob.page, blockId)).toHaveCount(0, { timeout: 5000 });
  await expect(bob.page.getByRole('heading', { name: 'Your unsaved text' })).toBeVisible();
  await expect(bob.page.getByText(`${merged} once${marker}`, { exact: true })).toBeVisible();
  const refusal = bob.page.waitForResponse(response => isEdit(response.request()));
  await unsent.continue();
  assert.equal((await refusal).status(), 404);
  const refusedRestore = await bob.context.request.post(`${origin}${restorePath}`, { data: restoreInput, headers: { origin } });
  assert.equal(refusedRestore.status(), 404);
  assert.equal((await document()).blocks[0].content.text.map(span => span.text).join(''), `${merged} once`);
  assert.deepEqual((await history()).items.map(item => item.id), savedHistory.items.map(item => item.id));
}
