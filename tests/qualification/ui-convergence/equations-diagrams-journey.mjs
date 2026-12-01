import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { expect } from '@playwright/test';
import { ok } from './two-people-support.mjs';

export async function equationsDiagramsJourney({page, context, origin, api}) {
  const {value: {containerId}} = await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Engineering', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const blockId = randomUUID();
  const {value: {pageId}} = await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId, title: 'Formula and diagram',
    blocks: [{id: blockId, blockType: 'paragraph', content: {text: [{text: 'Use '}]}, treePosition: 'a'}],
  });
  let blockAssetRequests = false;
  const blockedAssets = [];
  const external = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (blockAssetRequests && !url.pathname.startsWith('/api/')) {
      blockedAssets.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(`${origin}/app/pages/${pageId}`, {waitUntil: 'networkidle'});
  // The editor has loaded. From here on, only the native save API is available.
  // Block requests before first use so a lazy renderer cannot warm its cache.
  blockAssetRequests = true;
  const prose = page.locator(`[data-block-id="${blockId}"] [data-slate-editable]`);
  await prose.press('End');
  await prose.press('/');
  await page.getByRole('option', {name: 'Inline equation', exact: true}).click();
  const inlineSource = String.raw`x_1^2`;
  await page.getByLabel('LaTeX source', {exact: true}).fill(inlineSource);
  await page.getByRole('button', {name: 'Insert equation', exact: true}).click();
  const inlineMath = prose.locator('[data-slate-equation]');
  await expect(inlineMath.locator('.katex')).toBeVisible();
  await expect(inlineMath.locator('annotation')).toHaveText(inlineSource);
  assert.equal(await page.evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length), 1);

  async function add(name) {
    await page.getByRole('button', {name: /Add block/}).click();
    await page.getByRole('option', {name, exact: true}).click();
  }
  await add('Equation block');
  const equation = page.getByLabel('LaTeX equation source', {exact: true});
  await equation.fill(String.raw`\frac{1}{2}`);
  await expect(page.locator('.katex-display')).toBeVisible();
  await add('Mermaid diagram');
  const diagram = page.getByLabel('Mermaid diagram source', {exact: true});
  await diagram.fill('flowchart LR\n  A[Draft] --> B[Preview]');
  const preview = page.getByRole('img', {name: 'Mermaid diagram', exact: true});
  await expect(preview).toBeVisible();
  await preview.evaluate(image => image.decode());
  const equationSource = String.raw`\frac{3}{7}`;
  const diagramSource = 'flowchart LR\n  A[Draft] --> B[Review]\n  click A "https://external.invalid/diagram"\n';
  await equation.fill(equationSource);
  await diagram.fill(diagramSource);
  await expect(page.locator('.katex-display annotation')).toHaveText(equationSource);
  const svgSource = () => preview.evaluate(image => decodeURIComponent(image.getAttribute('src').split(',')[1]));
  await expect.poll(svgSource).toMatch(/<text[^>]*>Review<\/text>/);
  const svg = await svgSource();
  assert.match(svg, /^<svg /);
  assert.match(svg, /<(polyline|path) /);
  assert.doesNotMatch(svg, /external\.invalid|<style|<script|<foreignObject|<image|\shref=/i);
  assert.deepEqual(external, []);
  assert.deepEqual(blockedAssets, []);

  const readBlocks = async id => (await api(`/api/pages/${id}`)).blocks;
  await expect.poll(async () => {
    const blocks = await readBlocks(pageId);
    return {
      inline: blocks.find(block => block.id === blockId)?.content.text.find(span => span.equation)?.text,
      equation: blocks.find(block => block.blockType === 'equation')?.content.source,
      diagram: blocks.find(block => block.blockType === 'mermaid')?.content.source,
    };
  }).toEqual({inline: inlineSource, equation: equationSource, diagram: diagramSource});
  blockAssetRequests = false;
  await page.reload({waitUntil: 'networkidle'});
  await expect(inlineMath.locator('.katex')).toBeVisible();
  await expect(page.locator('.katex-display')).toBeVisible();
  await expect.poll(svgSource).toMatch(/<text[^>]*>Review<\/text>/);

  async function download(format) {
    await page.getByRole('button', {name: 'More', exact: true}).click();
    await page.getByRole('menuitem', {name: 'Export page', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: 'Export readable content', exact: true});
    await dialog.getByLabel('Format', {exact: true}).selectOption(format);
    const response = page.waitForResponse(result => new URL(result.url()).pathname === '/api/exports/readable');
    const pending = page.waitForEvent('download');
    await dialog.getByRole('button', {name: 'Download export', exact: true}).click();
    const result = await response;
    assert.equal(result.status(), 200, result.ok() ? undefined : await result.text());
    const file = await pending;
    await expect(dialog).toHaveCount(0);
    return unzipSync(await readFile(await file.path()));
  }

  const markdown = (await download('markdown'))[`pages/${pageId}.md`];
  const source = strFromU8(markdown);
  assert.ok(source.includes(`$${inlineSource}$`));
  for (const [language, code] of [['latex', equationSource], ['mermaid', diagramSource]]) {
    const fence = '`'.repeat(3);
    assert.ok(source.includes(`${fence}${language}\n${code}\n${fence}`));
  }
  const word = await download('docx');
  const xml = strFromU8(word['word/document.xml']);
  assert.equal(XMLValidator.validate(xml), true);
  const parser = new XMLParser({ignoreAttributes: false, preserveOrder: true});
  const body = JSON.stringify(parser.parse(xml));
  assert.match(body, /m:sSubSup/);
  assert.match(body, /m:oMathPara/);
  assert.match(body, /m:f/);
  const relationshipXml = strFromU8(word['word/_rels/document.xml.rels']);
  assert.equal(XMLValidator.validate(relationshipXml), true);
  const {Relationships: {Relationship: relationships}} = new XMLParser({ignoreAttributes: false}).parse(relationshipXml);
  const images = relationships.filter(item => item['@_Type'].endsWith('/image'));
  assert.equal(images.length, 1);
  assert.equal(images[0]['@_TargetMode'], undefined);
  assert.ok(relationships.every(item => item['@_TargetMode'] !== 'External'));
  assert.ok(xml.includes(`r:embed="${images[0]['@_Id']}"`));
  assert.doesNotMatch(xml, /r:link=|external\.invalid/);
  const image = word[`word/${images[0]['@_Target']}`];
  assert.ok(image?.length > 1000);
  assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  // Send the actual exported Markdown through the normal import door without
  // relying on the readable ZIP's canonical block manifest.
  const existing = new Set((await api('/api/pages')).items.map(item => item.id));
  await page.goto(origin + '/app/settings?section=portability', {waitUntil: 'networkidle'});
  const form = page.locator('.portability-panel > form');
  await form.getByRole('combobox', {name: /^Format/}).selectOption('markdown');
  await form.getByLabel('File', {exact: true}).setInputFiles({name: 'formula.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown)});
  await form.getByRole('button', {name: 'Upload and review', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Import · completed', exact: true})).toBeVisible();
  const imported = (await api('/api/pages')).items.find(item => !existing.has(item.id));
  assert.ok(imported);
  const restored = await readBlocks(imported.id);
  assert.equal(restored.find(block => block.blockType === 'equation')?.content.source, equationSource);
  assert.equal(restored.find(block => block.blockType === 'mermaid')?.content.source, diagramSource);
  assert.equal(restored.find(block => block.blockType === 'paragraph')?.content.text.find(span => span.equation)?.text, inlineSource);
  assert.deepEqual(external, []);
}
