import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { openNavigation } from './browser-support.mjs';
import { call, grant, ok } from './two-people-support.mjs';

const block = text => ({
  id: randomUUID(), blockType: 'paragraph', content: { text: [{ text }] }, treePosition: 'a',
});
const responseFor = (page, method, route) => page.waitForResponse(response =>
  response.request().method() === method && new URL(response.url()).pathname === route);

export async function keyboardPageCreationJourney(state, { bob }) {
  const { origin, api } = state;
  const { page, context } = bob;
  const ownerWrite = (route, input) => ok(state.context, origin, 'POST', route, {
    operationKey: randomUUID(), ...input,
  });
  const memberRead = route => ok(context, origin, 'GET', route);
  const space = (await api('/api/containers')).items.find(item => item.name === 'Handbook');
  const spacePages = `/api/pages?containerId=${space.id}`;
  const welcome = (await api(spacePages)).items.find(item => item.title === 'Welcome');
  const sourceTitle = 'Launch source';
  const sourceText = 'Confirm the on-call handoff before publishing.';
  const templateTitle = 'Launch handoff template';

  await ownerWrite('/api/sharing', {
    targetKind: 'container', targetId: space.id, principalKind: 'member', principalId: bob.id, level: 'edit',
  });
  const source = await ownerWrite('/api/pages', {
    containerId: space.id, title: sourceTitle, blocks: [block(sourceText)],
  });
  const template = await ownerWrite('/api/templates', {
    sourcePageId: source.value.pageId, includeChildren: false, containerId: null,
    title: templateTitle, description: 'A repeatable handoff.', category: 'Operations',
  });
  const templateRoute = `/api/templates/${template.value.id}`;
  const applyRoute = `${templateRoute}/apply`;

  const privateSpace = await ownerWrite('/api/containers', { name: 'Private procedures', visibility: 'private' });
  const privateId = privateSpace.value.id;
  const locked = await ownerWrite('/api/pages', {
    containerId: privateId, title: 'Escalation procedure', blocks: [block('Keep this procedure intact.')],
  });
  const lockedId = locked.value.pageId;
  const lockedRoute = `/api/pages/${lockedId}`;
  const privatePages = `/api/pages?containerId=${privateId}`;
  await grant(state.context, origin, lockedId, bob.id, 'edit');

  assert.equal((await memberRead('/api/session')).member.role, 'member');
  const beforeLock = await memberRead(templateRoute);
  assert.ok(beforeLock.applyDestinations.some(item => item.containerId === privateId && item.parentPageId === lockedId));
  assert.ok(!beforeLock.applyDestinations.some(item => item.containerId === privateId && item.parentPageId === null));
  await ownerWrite(`${lockedRoute}/lock`, { expectedRevisionId: (await api(lockedRoute)).page.revisionId });
  const lockedDocument = await memberRead(lockedRoute);
  assert.ok(lockedDocument.lock);
  assert.equal(lockedDocument.permissions.canEdit, false);
  assert.equal(lockedDocument.permissions.canUnlock, true);
  const lockedInventory = await api(privatePages);

  const beforeChild = (await memberRead(spacePages)).items;
  await page.goto(`${origin}/app/pages/${welcome.id}`, { waitUntil: 'networkidle' });
  await openNavigation(page);
  // Keep the pointer out of the tree so hover cannot mask a missing keyboard stop.
  const viewport = page.viewportSize();
  await page.mouse.move(viewport.width - 1, viewport.height - 1);
  const tree = page.getByRole('navigation', { name: 'Pages', exact: true });
  const link = title => tree.getByRole('link', { name: title, exact: true });
  const move = title => tree.getByRole('button', { name: `Move ${title} in tree`, exact: true });
  const create = title => tree.getByRole('button', { name: `Create child of ${title}`, exact: true });
  const footer = tree.getByRole('button', { name: 'Create page in Handbook', exact: true });
  for (const control of [create('Welcome'), create(sourceTitle)]) {
    await expect(control).toBeVisible();
    await expect(control).toHaveCSS('opacity', '1');
  }
  await tree.getByRole('textbox', { name: 'Filter pages in Handbook', exact: true }).focus();
  const stops = [link('Welcome'), move('Welcome'), create('Welcome'), link(sourceTitle), move(sourceTitle), create(sourceTitle), footer];
  for (const stop of stops) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
    await expect(stop).toHaveCSS('opacity', '1');
  }
  for (const stop of [create(sourceTitle), move(sourceTitle), link(sourceTitle), create('Welcome')]) {
    await page.keyboard.press('Shift+Tab');
    await expect(stop.and(page.locator(':focus-visible'))).toBeFocused();
    await expect(stop).toHaveCSS('opacity', '1');
    await expect(stop).toBeInViewport();
  }
  const [created] = await Promise.all([
    responseFor(page, 'POST', '/api/pages'),
    page.keyboard.press('Enter'),
  ]);
  assert.equal(created.status(), 200);
  await page.waitForURL(url => url.pathname.startsWith('/app/pages/') && url.pathname !== `/app/pages/${welcome.id}`);
  const childRoute = new URL(page.url()).pathname.replace('/app/', '/api/');
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Untitled');
  const child = await memberRead(childRoute);
  assert.equal(child.page.containerId, space.id);
  assert.equal(child.parentPageId, welcome.id);
  const additions = (await memberRead(spacePages)).items.filter(item => !beforeChild.some(before => before.id === item.id));
  assert.deepEqual(additions.map(item => item.id), [child.page.id]);

  await page.goto(origin + '/app/templates', { waitUntil: 'networkidle' });
  // The initial list can be rendered on the server. Searching makes a browser request.
  const [listed] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/templates' && url.searchParams.get('query') === templateTitle;
    }),
    page.getByRole('searchbox', { name: 'Find a template', exact: true }).fill(templateTitle),
  ]);
  assert.equal(listed.status(), 200, await listed.text());
  assert.deepEqual((await listed.json()).items.map(item => item.id), [template.value.id]);
  const choice = page.getByRole('button').filter({ has: page.getByRole('heading', { name: templateTitle, exact: true, level: 3 }) });
  const [previewed] = await Promise.all([responseFor(page, 'GET', templateRoute), choice.click()]);
  assert.equal(previewed.status(), 200, await previewed.text());
  const preview = page.locator('.template-preview');
  await expect(preview.getByRole('heading', { name: templateTitle, exact: true })).toBeVisible();
  await expect(preview).toContainText(sourceText);
  await preview.getByRole('button', { name: 'Use this template', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Use this template', exact: true });
  const destination = dialog.getByRole('combobox', { name: 'Create in', exact: true });
  await expect(destination.getByRole('option', { name: 'Inside Escalation procedure', exact: true })).toHaveCount(0);
  await destination.selectOption({ label: space.name });
  const [applied] = await Promise.all([
    responseFor(page, 'POST', applyRoute),
    dialog.getByRole('button', { name: 'Create page', exact: true }).click(),
  ]);
  assert.equal(applied.status(), 201);
  const selection = applied.request().postDataJSON();
  assert.equal(selection.containerId, space.id);
  assert.equal(selection.parentPageId, undefined);
  await page.waitForURL(url => url.pathname.startsWith('/app/pages/'));
  const copy = await memberRead(new URL(page.url()).pathname.replace('/app/', '/api/'));
  assert.equal(copy.page.containerId, space.id);
  assert.equal(copy.parentPageId, null);
  assert.notEqual(copy.page.id, source.value.pageId);
  assert.deepEqual(copy.blocks[0].content, { text: [{ text: sourceText }] });
  await expect(page.getByRole('textbox', { name: 'Paragraph', exact: true })).toHaveText(sourceText);

  // A stale picker can still submit the formerly writable page. The API must refuse it.
  const refused = await call(context, origin, 'POST', applyRoute, {
    operationKey: randomUUID(), expectedRevisionId: beforeLock.revisionId,
    containerId: privateId, parentPageId: lockedId,
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.code, 'PAGE_LOCKED');
  assert.deepEqual(await memberRead(lockedRoute), lockedDocument);
  assert.deepEqual(await api(privatePages), lockedInventory);

  let parentPageId = source.value.pageId;
  for (let depth = 1; depth <= 13; depth++) {
    const nested = await ownerWrite('/api/pages', {
      containerId: space.id, parentPageId, title: `Procedure level ${depth}`,
    });
    parentPageId = nested.value.pageId;
  }
  const deepest = 'Procedure level 13';
  await page.reload({ waitUntil: 'networkidle' });
  await openNavigation(page);
  await page.mouse.move(viewport.width - 1, viewport.height - 1);
  // Filtering reveals the entire ancestor chain without changing saved expansion.
  await tree.getByRole('textbox', { name: 'Filter pages in Handbook', exact: true }).fill(deepest);
  await expect(create(deepest)).toBeVisible();
  assert.equal(await tree.evaluate(element => element.scrollWidth - element.clientWidth), 0,
    'Deep rows fit the sidebar without horizontal scrolling.');
  await link(deepest).focus();
  for (const stop of [move(deepest), create(deepest), footer]) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await expect(create(deepest).and(page.locator(':focus-visible'))).toBeFocused();
  await expect(create(deepest)).toBeInViewport({ ratio: 1 });
}
