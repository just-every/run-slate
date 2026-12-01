import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { call, ok, withSecondPerson } from './two-people-support.mjs';

async function save(page, method, path, button, status = 200) {
  const pending = page.waitForResponse(response =>
    new URL(response.url()).pathname === path && response.request().method() === method);
  await button.click();
  const response = await pending;
  assert.equal(response.status(), status, await response.text());
  return (await response.json()).receipt;
}

export async function recordHistoryJourney(state, width) {
  await withSecondPerson(state, width, async ({ alice, bob }) => {
    const { origin } = state;
    const post = (path, data) => ok(alice.context, origin, 'POST', path, { operationKey: randomUUID(), ...data });
    const createdSpace = await post('/api/containers', { name: 'History space', visibility: 'private' });
    const containerId = createdSpace.value.id;
    const spaceApi = `/api/containers/${containerId}`;
    const spaceUrl = `${origin}/app/containers/${containerId}`;
    const spaceRevisions = [createdSpace.receipt];
    await alice.page.goto(spaceUrl, { waitUntil: 'networkidle' });
    await alice.page.getByRole('navigation', { name: 'Space navigation' }).getByRole('button', { name: 'Settings' }).click();
    for (const title of ['History space draft', 'History space final']) {
      await alice.page.getByRole('button', { name: 'Edit details', exact: true }).click();
      const dialog = alice.page.getByRole('dialog', { name: 'Space details' });
      await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(title);
      spaceRevisions.push(await save(alice.page, 'PATCH', spaceApi, dialog.getByRole('button', { name: 'Save settings' })));
      await expect(dialog).toBeHidden();
      await expect(alice.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }

    const pageId = (await post('/api/pages', { containerId, title: 'History source page' })).value.pageId;
    const createdTemplate = await post('/api/templates', {
      containerId, sourcePageId: pageId, includeChildren: false,
      title: 'History template', description: '', category: 'Documentation',
    });
    const templateId = createdTemplate.value.id;
    const templateUrl = `${origin}/app/templates/${templateId}`;
    const templateRevisions = [createdTemplate.receipt];
    await alice.page.goto(templateUrl, { waitUntil: 'networkidle' });
    for (const title of ['History template draft', 'History template final']) {
      await alice.page.getByRole('button', { name: 'Update from a page' }).click();
      const dialog = alice.page.getByRole('dialog', { name: 'Update this template' });
      await dialog.getByRole('combobox', { name: 'Source page' }).selectOption(pageId);
      await dialog.getByRole('combobox', { name: 'Collection' }).selectOption(containerId);
      await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(title);
      templateRevisions.push(await save(alice.page, 'POST', '/api/templates', dialog.getByRole('button', { name: 'Save updated template' }), 201));
      await expect(dialog).toBeHidden();
      await expect(alice.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }

    const createdComment = await post(`/api/comments/page/${pageId}`, { body: [{ text: 'History comment' }] });
    const { id: commentId, threadId } = createdComment.value;
    const discussionUrl = `${origin}/app/pages/${pageId}?detail=comments`;
    const threadRevisions = [createdComment.receipt];
    await alice.page.goto(discussionUrl, { waitUntil: 'networkidle' });
    const article = alice.page.locator(`#comment-${commentId}`);
    for (const body of ['History comment draft', 'History comment final']) {
      await article.getByRole('button', { name: 'Edit', exact: true }).click();
      const dialog = alice.page.getByRole('dialog', { name: 'Edit comment' });
      await dialog.getByRole('textbox', { name: 'Edit comment text' }).fill(body);
      threadRevisions.push(await save(alice.page, 'PATCH', `/api/comments/${commentId}`, dialog.getByRole('button', { name: 'Save comment' })));
      await expect(dialog).toBeHidden();
      await expect(article).toContainText(body);
    }

    const grant = { targetKind: 'container', targetId: containerId, principalKind: 'member', principalId: bob.id, level: 'view' };
    const { value: { id: grantId } } = await post('/api/sharing', grant);
    assert.equal((await ok(bob.context, origin, 'GET', `/api/pages/${pageId}`)).permissions.level, 'view');
    const cases = [
      { url: spaceUrl, path: spaceApi + '/history', title: 'Space history', receipts: spaceRevisions,
        origins: ['containers.create', 'containers.update', 'containers.update'], labels: ['Created space', 'Edited space', 'Edited space'] },
      { url: templateUrl, path: `/api/templates/${templateId}/history`, title: 'Template history', receipts: templateRevisions,
        origins: ['templates.save', 'templates.save', 'templates.save'], labels: ['Saved template', 'Saved template', 'Saved template'] },
      { url: discussionUrl, path: `/api/comments/thread/${threadId}/history`, title: 'Thread history', receipts: threadRevisions,
        origins: ['comments.create', 'comments.edit', 'comments.edit'], labels: ['Added comment', 'Edited comment', 'Edited comment'] },
    ];

    for (const { url, path, title, receipts, origins, labels } of cases) {
      await bob.page.goto(url, { waitUntil: 'networkidle' });
      const disclosure = bob.page.locator('details.record-history').filter({ hasText: title });
      const pending = bob.page.waitForResponse(response => new URL(response.url()).pathname === path);
      await disclosure.getByText(title, { exact: true }).click();
      const response = await pending;
      assert.equal(response.status(), 200);
      assert.equal(response.headers()['cache-control'], 'no-store');
      const expected = receipts.map((receipt, index) => ({
        id: receipt.revisionId, createdAt: receipt.committedAt, authorMemberId: 'browser-owner',
        authorDisplayName: alice.name, ordinal: null, origin: origins[index],
      })).reverse();
      assert.deepEqual(await response.json(), { items: expected });
      const rows = disclosure.getByRole('listitem');
      await expect(rows).toHaveCount(expected.length);
      for (const [index, entry] of expected.entries()) {
        const row = rows.nth(index);
        await expect(row.locator('time')).toHaveAttribute('datetime', entry.createdAt);
        await expect(row.locator('time')).toBeVisible();
        await expect(row).toContainText(`${alice.name} · ${labels[labels.length - 1 - index]}`);
      }
      await expect(disclosure.locator('button, input, textarea, [contenteditable=true]')).toHaveCount(0);
      assert.equal((await call(alice.context, origin, 'PATCH', path, { origin: 'changed' })).status, 404);
      assert.deepEqual(await ok(alice.context, origin, 'GET', path), { items: expected });
    }

    const templatePath = `/api/templates/${templateId}`;
    const deleted = await post(templatePath + '/change', {
      expectedRevisionId: templateRevisions.at(-1).revisionId, action: 'delete',
    });
    assert.equal((await call(bob.context, origin, 'GET', templatePath)).status, 404);
    await bob.page.goto(spaceUrl, { waitUntil: 'networkidle' });
    await bob.page.getByRole('navigation', { name: 'Space navigation' }).getByRole('button', { name: 'Templates' }).click();
    await bob.page.getByRole('button', { name: 'Filter templates' }).click();
    await bob.page.getByRole('combobox', { name: 'Show' }).selectOption('deleted');
    await bob.page.keyboard.press('Escape');
    await bob.page.getByRole('button', { name: /History template final/ }).click();
    const deletedHistory = bob.page.locator('.deleted-template-actions details.record-history');
    await deletedHistory.getByText('Template history', { exact: true }).click();
    await expect(deletedHistory.getByRole('listitem')).toHaveCount(4);
    await expect(deletedHistory.getByRole('listitem').first()).toContainText(`${alice.name} · Deleted template`);
    assert.equal((await ok(bob.context, origin, 'GET', templatePath + '/history')).items[0].id, deleted.receipt.revisionId);

    await post('/api/sharing', { ...grant, id: grantId, revoke: true });
    assert.equal((await ok(bob.context, origin, 'GET', '/api/session')).member.id, bob.id);
    for (const { url, path, title } of cases) {
      assert.deepEqual(await call(bob.context, origin, 'GET', path), {
        status: 404, body: { code: 'NOT_FOUND', message: 'Not found.' },
      });
      await bob.page.goto(url, { waitUntil: 'networkidle' });
      await expect(bob.page.getByText(title, { exact: true })).toHaveCount(0);
    }
  });
}
