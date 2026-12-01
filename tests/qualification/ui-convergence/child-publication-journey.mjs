import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { call, grant, ok } from './two-people-support.mjs';

export async function childPublicationJourney({ page, context, origin, api, readerCookie }) {
  const container = (await api('/api/containers')).items.find(item => item.name === 'Handbook');
  const workspace = await api('/api/workspace');
  const { name, mark, description, guestAccess, policies } = workspace;
  await ok(context, origin, 'PUT', '/api/workspace', {
    operationKey: crypto.randomUUID(), expectedRevisionId: workspace.revisionId,
    name, mark, description, guestAccess, policies, publicLinkAccess: 'allowed', anonymousAccess: 'allowed',
  });
  await ok(context, origin, 'POST', '/api/sharing/container-settings', {
    operationKey: crypto.randomUUID(), id: container.id, expectedRevisionId: container.revisionId,
    visibility: container.visibility, guestAccess: container.guestAccess,
    publicLinkAccess: 'allowed', anonymousAccess: 'allowed',
  });

  const create = async (title, parentPageId) => (await ok(context, origin, 'POST', '/api/pages', {
    operationKey: crypto.randomUUID(), containerId: container.id, parentPageId, title,
  })).value;
  const parent = await create('Release handbook');
  const selected = await create('Launch checklist', parent.pageId);
  const unselected = await create('Internal notes', parent.pageId);
  const grandchild = await create('Checklist details', selected.pageId);
  const slugFor = child => `page-${child.pageId.toLowerCase()}`;
  const parentSlug = 'release-handbook';
  const selectedSlug = 'launch-checklist';
  const publicationPath = `/api/publishing/${parent.pageId}`;
  const exposure = async child => (await api(`/api/publishing/${child.pageId}`)).exposure;
  await ok(context, origin, 'PUT', `/api/pages/${parent.pageId}/blocks`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: parent.revisionId,
    blocks: [[selected, 'Read the launch checklist'], [unselected, 'Read the internal notes']].map(([child, text], index) => ({
      id: crypto.randomUUID(), blockType: 'paragraph', treePosition: `${index + 1}`,
      content: { text: [{ text, link: { href: `/app/pages/${child.pageId}` } }] },
    })),
  });

  const anonymous = await context.browser().newContext({ viewport: page.viewportSize() });
  const reader = await context.browser().newContext();
  try {
    const publicPage = await anonymous.newPage();
    const visit = async (slug, status) => {
      const response = await publicPage.goto(`${origin}/p/${slug}`);
      assert.equal(response.status(), status);
      assert.equal(await response.request().headerValue('cookie'), null);
    };
    const openSettings = async (button) => {
      await page.getByRole('button', { name: button, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Public page settings', exact: true });
      await expect(dialog.getByRole('group', { name: 'Child pages to publish', exact: true })).toBeVisible();
      return dialog;
    };
    const save = async dialog => {
      const saved = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === publicationPath);
      await dialog.getByRole('button', { name: 'Save public page', exact: true }).click();
      const response = await saved;
      assert.equal(response.status(), 200, await response.text());
      await expect(dialog).not.toBeVisible();
      return response.request().postDataJSON();
    };
    const expectPrivate = async (child, slug = slugFor(child)) => {
      assert.equal(await exposure(child), null);
      await visit(slug, 404);
      await expect(publicPage.getByRole('heading', { name: 'This link is no longer available.' })).toBeVisible();
    };

    await page.goto(`${origin}/app/pages/${parent.pageId}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Public access', exact: true }).click();
    let dialog = await openSettings('Set up public page');
    await expect(dialog.getByRole('checkbox', { name: 'Launch checklist', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Internal notes', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Checklist details', exact: true })).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Public address', exact: true }).fill(parentSlug);
    const parentOnly = await save(dialog);
    assert.equal(parentOnly.children, undefined);
    await visit(parentSlug, 200);
    await expect(publicPage.getByRole('heading', { name: 'Release handbook', exact: true })).toBeVisible();
    for (const text of ['Read the launch checklist', 'Read the internal notes']) {
      await expect(publicPage.getByText(text, { exact: true })).toBeVisible();
      await expect(publicPage.getByRole('link', { name: text, exact: true })).toHaveCount(0);
    }
    await expectPrivate(selected);
    await expectPrivate(unselected);

    // Grant full authority on the parent while removing inheritance on one child.
    await reader.addCookies([{ name: 'slate_session', value: readerCookie.split('=')[1], url: origin }]);
    await grant(context, origin, parent.pageId, 'browser-reader', 'full');
    await grant(context, origin, unselected.pageId, 'browser-owner', 'full');
    const childDocument = await api(`/api/pages/${unselected.pageId}`);
    await ok(context, origin, 'PUT', `/api/sharing/pages/${unselected.pageId}/inheritance`, {
      operationKey: crypto.randomUUID(), expectedRevisionId: childDocument.page.revisionId, restricted: true,
    });
    const readerChoices = await ok(reader, origin, 'GET', `${publicationPath}/children`);
    assert.deepEqual(readerChoices.items.map(child => child.pageId), [selected.pageId]);
    const childSelection = async child => ({
      pageId: child.pageId, slug: slugFor(child),
      expectedRevisionId: (await api(`/api/pages/${child.pageId}`)).page.revisionId,
    });
    const publish = async (actor, child) => call(actor, origin, 'POST', publicationPath, {
      ...parentOnly, slug: 'refused-parent-address', operationKey: crypto.randomUUID(),
      children: [await childSelection(selected), await childSelection(child)],
    });
    for (const [actor, child] of [[context, grandchild], [reader, unselected]]) {
      const refused = await publish(actor, child);
      assert.equal(refused.status, 404);
      assert.equal(refused.body.code, 'NOT_FOUND');
      assert.equal((await exposure(parent)).slug, parentSlug);
      assert.equal(await exposure(selected), null, 'The whole batch is refused when any selection is invalid.');
      assert.equal(await exposure(child), null);
    }

    const staleSelection = await childSelection(selected);
    await ok(context, origin, 'PATCH', `/api/pages/${selected.pageId}`, {
      operationKey: crypto.randomUUID(), expectedRevisionId: staleSelection.expectedRevisionId,
      properties: { icon: '✓' },
    });
    const stale = await call(context, origin, 'POST', publicationPath, {
      ...parentOnly, slug: 'stale-parent-address', operationKey: crypto.randomUUID(), children: [staleSelection],
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'REVISION_CONFLICT');
    assert.equal((await exposure(parent)).slug, parentSlug);
    assert.equal(await exposure(selected), null);

    dialog = await openSettings('Edit public settings');
    await dialog.getByRole('checkbox', { name: 'Launch checklist', exact: true }).check();
    await expect(dialog.getByText(`${origin}/p/${slugFor(selected)}`, { exact: true })).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Public address for Launch checklist', exact: true }).fill(selectedSlug);
    await expect(dialog.getByText(`${origin}/p/${selectedSlug}`, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Internal notes', exact: true })).not.toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Allow search engines to index this page', exact: true }).check();
    const selectedPublish = await save(dialog);
    assert.deepEqual(selectedPublish.children, [{ ...(await childSelection(selected)), slug: selectedSlug }]);
    await visit(parentSlug, 200);
    await expect(publicPage.getByRole('link', { name: 'Read the launch checklist', exact: true })).toHaveAttribute('href', `/p/${selectedSlug}`);
    await expect(publicPage.getByText('Read the internal notes', { exact: true })).toBeVisible();
    await expect(publicPage.getByRole('link', { name: 'Read the internal notes', exact: true })).toHaveCount(0);
    await visit(selectedSlug, 200);
    await expect(publicPage.getByRole('heading', { name: 'Launch checklist', exact: true })).toBeVisible();
    assert.equal((await exposure(selected)).indexable, false);
    await expectPrivate(unselected);
    await expectPrivate(grandchild);

    const later = await create('Later addition', parent.pageId);
    await expectPrivate(later);
    dialog = await openSettings('Edit public settings');
    await expect(dialog.getByRole('checkbox', { name: 'Later addition', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Launch checklist', exact: true })).toHaveCount(0);
    assert.equal((await save(dialog)).children, undefined);
    await expectPrivate(later);
    await visit(selectedSlug, 200);
  } finally {
    await anonymous.close();
    await reader.close();
  }
}
