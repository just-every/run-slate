import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { call, ok, withSecondPerson } from './two-people-support.mjs';

export async function knowledgeCardsJourney(state) {
  const { context, origin } = state;
  const post = (path, fields) => ok(context, origin, 'POST', path, { operationKey: randomUUID(), ...fields });
  const { value: { id: containerId } } = await post('/api/containers', { name: 'Dispatch collection', visibility: 'private' });
  const collection = `${origin}/app/containers/${containerId}`;
  const title = 'How do we hand off a dispatch?';
  const words = Array.from({ length: 600 }, (_, index) => `handoffword${index + 1}`);
  const fullText = words.join(' ');
  const query = words.at(-1);
  const searchApi = '/api/search?' + new URLSearchParams({ q: query });

  await withSecondPerson(state, state.page.viewportSize().width, async ({ bob }) => {
    const { page } = bob;
    const read = route => ok(bob.context, origin, 'GET', route);
    const authority = { targetKind: 'container', targetId: containerId, principalKind: 'member', principalId: bob.id };
    const { value: { id: grantId } } = await post('/api/sharing', { ...authority, level: 'edit' });
    const create = fields => call(bob.context, origin, 'POST', '/api/pages', {
      operationKey: randomUUID(), containerId, pageKind: 'card', title, ...fields,
    });
    const invalidTitle = await create({ title: 'Dispatch handoff' });
    assert.equal(invalidTitle.status, 400);
    assert.equal(invalidTitle.body.code, 'INVALID_CARD_TITLE');
    const invalidOwner = await create({ properties: { ownerMemberId: 'another-workspace-member' } });
    assert.equal(invalidOwner.status, 400);
    assert.equal(invalidOwner.body.code, 'INVALID_OWNER');

    await page.goto(collection);
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const cardList = page.getByRole('region', { name: 'Card collection' });
    await expect(cardList.getByText('No cards yet')).toBeVisible();
    await cardList.getByRole('button', { name: 'Create card' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create a card' });
    await dialog.getByRole('textbox', { name: 'Question title', exact: true }).fill(title);
    await dialog.getByRole('combobox', { name: 'Owner', exact: true }).selectOption('browser-owner');
    await expect(dialog.getByText('Verification required', { exact: true })).toBeVisible();
    const answer = dialog.getByRole('textbox', { name: 'Answer', exact: true });
    await answer.fill(words.slice(0, 500).join(' '));
    await expect(dialog.getByText('Consider using a page', { exact: false })).toHaveCount(0);
    await answer.fill(fullText);
    await expect(dialog.getByRole('status')).toContainText('This card has 600 words. Consider using a page');
    await dialog.getByRole('button', { name: 'Save card' }).click();
    await page.waitForURL('**/app/pages/*');
    const pageId = new URL(page.url()).pathname.split('/').at(-1);
    const pageRoute = `/api/pages/${pageId}`;
    await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue(title);
    await expect(page.getByText('This card has 600 words.', { exact: false })).toBeVisible();
    const saved = await read(pageRoute);
    assert.equal(saved.page.containerId, containerId);
    assert.equal(saved.properties.ownerMemberId, 'browser-owner');
    assert.equal(saved.verificationRequired, true);
    assert.equal(saved.verification, undefined);
    assert.deepEqual(saved.blocks.map(block => block.content.text), [[{ text: fullText }]]);
    assert.deepEqual((await read(searchApi)).items.map(item => [item.pageKind, item.trust.state]), [['card', 'unverified']]);

    await expect(page.getByRole('link', { name: 'Verification required', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Verification required', exact: true }).click();
    await page.getByRole('combobox', { name: 'Set page status', exact: true }).selectOption('verified');
    const confirmation = page.getByRole('dialog', { name: 'Verify this exact revision' });
    const verified = page.waitForResponse(response => new URL(response.url()).pathname === `/api/status/page/${pageId}` && response.request().method() === 'POST');
    await confirmation.getByRole('button', { name: 'I reviewed this revision' }).click();
    const receipt = await verified;
    assert.equal(receipt.status(), 200, await receipt.text());
    assert.equal(receipt.request().postDataJSON().attestRevisionId, saved.workingRevisionId);

    await post('/api/sharing', { ...authority, id: grantId, level: 'view' });
    await page.goto(collection);
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect(cardList.getByRole('link', { name: title, exact: true })).toBeVisible();
    await expect(cardList.getByRole('button', { name: 'Create card' })).toHaveCount(0);

    const search = `${origin}/app/search?q=${query}`;
    await page.goto(search);
    const result = page.locator('.search-results > li.result-card');
    await expect(result.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(result.locator('.eyebrow')).toHaveText('Card');
    await expect(result.locator('.trust-state')).toHaveText('Verified');
    const readerDocument = await read(pageRoute);
    assert.equal(readerDocument.permissions.level, 'view');
    assert.deepEqual(readerDocument.blocks, saved.blocks, 'The entire answer survives verification and a second read.');

    await post('/api/sharing', { ...authority, id: grantId, level: 'view', revoke: true });
    await page.goto(search);
    await expect(page.getByText(`No matches for “${query}”.`)).toBeVisible();
    await expect(result).toHaveCount(0);
    assert.deepEqual((await read(searchApi)).items, []);
    assert.equal((await call(bob.context, origin, 'GET', pageRoute)).status, 404);
    assert.deepEqual((await state.api(searchApi)).items.map(item => [item.id, item.trust.state]), [[pageId, 'verified']]);
  });
}
