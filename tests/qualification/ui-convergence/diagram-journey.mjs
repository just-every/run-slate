import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { ok } from './two-people-support.mjs';

export async function diagramJourney({ page, context, origin, api, switchIdentity }) {
  await switchIdentity('owner');
  const space = (await ok(context, origin, 'POST', '/api/containers', {
    operationKey: crypto.randomUUID(), name: 'Engineering', visibility: 'private',
  })).value;
  const { pageId } = (await ok(context, origin, 'POST', '/api/pages', {
    operationKey: crypto.randomUUID(), title: 'Process map', containerId: space.id,
  })).value;
  const pagePath = `/api/pages/${pageId}`;
  await ok(context, origin, 'POST', '/api/sharing', {
    operationKey: crypto.randomUUID(), targetKind: 'page', targetId: pageId,
    principalKind: 'member', principalId: 'browser-reader', level: 'edit',
  });
  const external = [];
  const watch = view => view.on('request', request => {
    const url = new URL(request.url());
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.origin.replace(/^ws/, 'http') !== origin)
      external.push(request.url());
  });
  watch(context);
  await switchIdentity('reader');
  await page.goto(`${origin}/app/pages/${pageId}`);
  await page.getByRole('button', { name: /Add block/ }).click();
  await page.getByRole('option', { name: 'Diagram', exact: true }).click();
  const readDiagram = async () => (await api(pagePath)).blocks.find(block => block.blockType === 'diagram');
  await expect.poll(readDiagram).toBeTruthy();
  const initial = await readDiagram();
  await page.getByRole('button', { name: 'Create diagram', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Diagram editor', exact: true });
  const editor = dialog.frameLocator('iframe');
  const save = dialog.getByRole('button', { name: 'Save diagram', exact: true });
  await expect(save).toBeEnabled({ timeout: 15000 });
  const canvas = editor.locator('.geDiagramContainer');
  await canvas.dblclick({ position: { x: 225, y: 205 } });
  const shape = canvas.locator('svg rect[stroke="#000000"]').first();
  await expect(shape).toBeVisible();
  await shape.dblclick();
  await page.keyboard.type('Review order');
  await page.keyboard.press('Escape');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await readDiagram()).revisionId).not.toBe(initial.revisionId);
  const saved = await readDiagram();
  assert.ok(saved.content.source.startsWith('<mxfile'));
  assert.match(saved.content.preview, /Review order/);
  assert.ok(!saved.content.preview.includes('foreignObject'));

  await page.reload();
  await expect(page.getByRole('img', { name: 'Diagram', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit diagram', exact: true }).click();
  await expect(save).toBeEnabled({ timeout: 15000 });
  await expect(canvas.getByText('Review order', { exact: true }).first()).toBeVisible();
  // A same-frame link must stay inert even for an origin allowed to host the
  // seed's separate provider embeds.
  const externalLink = 'https://www.youtube-nocookie.com/embed/diagram-link';
  await context.route(externalLink, route => route.abort());
  await canvas.evaluate((_, url) => { window.Graph.prototype.openLink(url, '_self'); }, externalLink);
  await expect(canvas.getByText('Review order', { exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .drawio', exact: true }).click();
  const source = await download;
  assert.equal(source.suggestedFilename(), 'diagram.drawio');
  assert.equal(await readFile(await source.path(), 'utf8'), saved.content.source);

  // The owner exposes the saved revision. The editor's Word export still uses
  // the same reader-scoped route as other page exports.
  const readerExport = await context.request.post(origin + '/api/exports/readable', {
    data: { scope: 'page', id: pageId, format: 'docx', includeComments: false },
  });
  assert.equal(readerExport.status(), 200);
  const entries = unzipSync(await readerExport.body());
  assert.equal(strFromU8(entries['word/media/image1.svg']), saved.content.preview);
  assert.match(strFromU8(entries['word/document.xml']), /<asvg:svgBlip r:embed="image1"/);
  const relations = strFromU8(entries['word/_rels/document.xml.rels']);
  assert.match(relations, /\/image" Target="media\/image1\.svg"/);
  assert.doesNotMatch(relations, /TargetMode="External"/);

  await switchIdentity('owner');
  const doc = await api(pagePath);
  if (doc.publishedRevisionId !== doc.workingRevisionId) {
    await ok(context, origin, 'POST', `${pagePath}/publish`, { operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId });
  }
  await ok(context, origin, 'POST', `/api/publishing/${pageId}`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: (await api(pagePath)).page.revisionId,
    host: new URL(origin).host, slug: 'process-map',
  });
  const visitor = await context.browser().newContext({ viewport: page.viewportSize() });
  watch(visitor);
  try {
    const view = await visitor.newPage();
    await view.goto(origin + '/p/process-map');
    const preview = view.getByRole('img', { name: 'Diagram', exact: true });
    await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    const publicSvg = await visitor.request.get(origin + await preview.getAttribute('src'));
    assert.equal(await publicSvg.text(), saved.content.preview);
    const publicDownload = view.waitForEvent('download');
    await view.getByRole('link', { name: 'Download .drawio', exact: true }).click();
    assert.equal(await readFile(await (await publicDownload).path(), 'utf8'), saved.content.source);
    assert.deepEqual(external, []);
  } finally {
    await visitor.close();
  }
}
