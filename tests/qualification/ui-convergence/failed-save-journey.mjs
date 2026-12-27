import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { accessible } from './browser-evidence.mjs';

/** A genuine validation refusal from the emitted Worker, with no replaced response. */
export async function failedSaveJourney({ page, origin, api }) {
  const welcome = (await api('/api/pages')).items.find(item => item.title === 'Welcome');
  await page.goto(`${origin}/app/pages/${welcome.id}`, { waitUntil: 'networkidle' });
  const title = page.getByRole('textbox', { name: 'Page title', exact: true });
  const unsent = 'Escalation procedure: '.repeat(60);
  const refused = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/pages/${welcome.id}` && response.status() === 400);
  await title.fill(unsent);
  await title.press('Tab');
  await refused;
  const failed = page.getByRole('status').filter({ hasText: /^Not saved/ });
  await expect(failed).toBeVisible();
  await expect(failed).toContainText('The submitted values are invalid');
  await expect(page.getByRole('status').filter({ hasText: /^Saved/ })).toHaveCount(0);
  await expect(title).toHaveValue(unsent);
  assert.equal((await api(`/api/pages/${welcome.id}`)).page.title, 'Welcome');
  const reader = await page.context().newPage();
  try {
    await reader.goto(page.url(), { waitUntil: 'networkidle' });
    await expect(reader.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue('Welcome');
  } finally { await reader.close(); }
  await accessible(page, 'rejected title retains unsent value');
  const retry = page.getByRole('button', { name: 'Try saving again', exact: true });
  const refusedAgain = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/pages/${welcome.id}` && response.status() === 400);
  await retry.click();
  await refusedAgain;
  await expect(failed).toBeVisible();
  await expect(title).toHaveValue(unsent);
  const corrected = 'Escalation procedure and on-call responsibilities';
  await title.fill(corrected);
  await title.press('Tab');
  await page.waitForTimeout(900);
  await expect(failed).toBeVisible();
  assert.equal((await api(`/api/pages/${welcome.id}`)).page.title, 'Welcome', 'Correcting a refused draft still waits for explicit retry.');
  await retry.click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  assert.equal((await api(`/api/pages/${welcome.id}`)).page.title, corrected);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(title).toHaveValue(corrected);
  await accessible(page, 'explicit retry commits corrected title');
  await interruptedEdits(page, origin, api, welcome.id);
}

/** Two tabs of the same local workspace. Only the first loses its connection. */
async function interruptedEdits(page, origin, api, pageId) {
  const other = await page.context().newPage();
  const paragraphs = view => view.getByRole('textbox', { name: 'Paragraph', exact: true });
  const paragraph = view => paragraphs(view).first();
  const button = (view, name) => view.getByRole('button', { name, exact: true });
  const saved = view => expect(view.locator('.editor-save-status')).toHaveText('Saved');
  const history = async () => (await api(`/api/revisions/${pageId}`)).items.map(item => item.id);
  const disconnect = route => route.abort('connectionrefused');
  const initial = 'Fit the back panel.';
  const local = 'Add marigold spacers.';
  const shared = 'Align the panel with the guide.';
  const later = 'Align the panel with the blue guide.';
  try {
    await page.locator('[data-page-editor] [data-slate-editable]').first().fill(initial);
    await saved(page);
    await other.goto(`${origin}/app/pages/${pageId}`, { waitUntil: 'networkidle' });
    await expect(paragraph(other)).toHaveText(initial);
    await page.route('**/api/**', disconnect);
    try {
      await paragraph(page).fill(local);
      await expect(page.getByRole('status').filter({ hasText: /^Offline/ })).toBeVisible();
      await expect(page.locator('.editor-save-status')).toHaveCount(0);
      await paragraph(other).fill(shared);
      await saved(other);
    } finally { await page.unroute('**/api/**', disconnect); }

    const before = await history();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(paragraph(page)).toHaveText(local);
    await expect(page.getByRole('status').filter({ hasText: /unsaved edit was recovered/ })).toBeVisible();
    await expect(paragraph(other)).toHaveText(shared);
    for (const route of ['/api/navigation', '/api/pages', `/api/pages/${pageId}`])
      assert.ok(!JSON.stringify(await api(route)).includes('marigold'), `Draft leaked into ${route}`);
    assert.ok(!(await api('/api/search?q=marigold')).items.some(item => item.id === pageId));
    const result = await page.context().request.post(origin + '/api/exports/readable', {
      headers: { origin }, data: { scope: 'page', id: pageId, format: 'markdown' },
    });
    assert.equal(result.status(), 200);
    const archive = unzipSync(await result.body());
    assert.ok(new TextDecoder().decode(archive[`pages/${pageId}.md`]).includes(shared));
    for (const entry of Object.values(archive)) assert.ok(!new TextDecoder().decode(entry).includes('marigold'));

    const dialog = page.getByRole('dialog', { name: 'Resolve this block’s changes' });
    const draft = dialog.getByRole('textbox', { name: 'Your unsaved text' });
    await button(page, 'Compare').click();
    await expect(dialog).toContainText(shared);
    await draft.fill(`${shared} ${local}`);
    await button(dialog, 'Cancel').click();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(paragraph(page)).toHaveText(`${shared} ${local}`);
    assert.deepEqual(await history(), before, 'Comparing, editing and cancelling never commits the recovery copy.');

    await button(page, 'Compare').click();
    await expect(dialog).toContainText(shared);
    await paragraph(other).fill(later);
    await saved(other);
    const competed = await history();
    const patch = () => page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes(`/api/pages/${pageId}/blocks/`));
    const refused = patch();
    await button(dialog, 'Save my version').click();
    assert.equal((await refused).status(), 409, 'A comparison cannot silently replace a newer edit.');
    await expect(dialog.getByRole('alert')).toContainText('changed again');
    await expect(dialog).toContainText(later);
    await expect(draft).toHaveText(`${shared} ${local}`);
    assert.deepEqual(await history(), competed);
    const combined = `${later} ${local}`;
    await draft.fill(combined);
    const confirmation = patch();
    await button(dialog, 'Save my version').click();
    const response = await confirmation;
    assert.equal(response.status(), 200);
    await saved(page);
    await page.reload({ waitUntil: 'networkidle' });
    await saved(page);
    await expect(paragraph(page)).toHaveText(combined);
    await expect(paragraph(other)).toHaveText(combined, { timeout: 10000 });
    assert.deepEqual(await history(), [(await response.json()).value.revisionId, ...competed]);
    assert.ok((await api('/api/search?q=marigold')).items.some(item => item.id === pageId));

    // Keep typing during the first request. After it fails, the old debounce
    // must not publish either version behind the writer's back.
    const previous = await history();
    const path = `**/api/pages/${pageId}/blocks/*`;
    const release = Promise.withResolvers();
    const interrupt = async route => { await release.promise; await disconnect(route); };
    await page.route(path, interrupt, { times: 1 });
    try {
      const dispatch = page.waitForRequest(path);
      await paragraph(page).fill('Discarded count of eight.');
      await dispatch;
      await paragraph(page).fill('Count the spacers.');
      release.resolve();
      await expect(page.getByRole('status').filter({ hasText: /^Offline/ })).toBeVisible();
      await page.waitForTimeout(900);
      assert.deepEqual(await history(), previous);
      await paragraph(page).fill('Count six spacers.');
    } finally {
      release.resolve();
      await page.unroute(path, interrupt);
    }
    await page.reload({ waitUntil: 'networkidle' });
    await expect(paragraph(page)).toHaveText('Count six spacers.');
    await button(page, 'Try saving again').click();
    await saved(page);
    await other.reload({ waitUntil: 'networkidle' });
    await expect(paragraph(other)).toHaveText('Count six spacers.');
    const final = await history();
    assert.deepEqual(final.slice(1), previous, 'Only the reviewed wording enters history.');

    // A new step keeps its place between two existing steps, even if one changes.
    const extra = 'Bag the spare clips separately.';
    const neighbour = 'Count six brass spacers.';
    const last = 'Close the carton.';
    await paragraph(page).press('End');
    await paragraph(page).press('Enter');
    await paragraphs(page).nth(1).fill(last);
    await saved(page);
    await other.reload({ waitUntil: 'networkidle' });
    await expect(paragraphs(other)).toHaveText(['Count six spacers.', last]);
    await page.route('**/api/**', disconnect);
    try {
      await paragraph(page).press('End');
      await paragraph(page).press('Enter');
      await expect(button(page, 'Try saving inserted blocks again')).toBeVisible();
      await page.keyboard.type(extra);
      await expect(paragraphs(page)).toHaveText(['Count six spacers.', extra, last]);
      await paragraph(other).fill(neighbour);
      await saved(other);
    } finally { await page.unroute('**/api/**', disconnect); }
    const preceding = await history();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(paragraphs(page)).toHaveText([neighbour, extra, last]);
    await expect(paragraphs(other)).toHaveText([neighbour, last]);
    await button(page, 'Try saving inserted blocks again').click();
    await saved(page);
    await other.reload({ waitUntil: 'networkidle' });
    await expect(paragraphs(other)).toHaveText([neighbour, extra, last]);
    assert.deepEqual((await history()).slice(1), preceding);
  } finally { await other.close(); }
}
