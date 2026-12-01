import {env} from 'cloudflare:test';
import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {expect} from 'vitest';
import {createApi} from '../../../src/core/app/hono';
import {parseImport} from '../../../src/core/features/imports/index';
import {importBlocks} from '../../../src/core/features/imports/blocks';
import {renderPublicDocument} from '../../../src/core/features/publishing/render';
import {wordEquation, mathNamespace} from '../../../src/core/features/workspace-export/docx-equation';
import {markdownDocument} from '../../../src/core/features/workspace-export/markdown';
import type {BlockView} from '../../../src/core/shared/api/content';
import {contract} from '../contract';
import {seedMember, seedWorkspace, sessionFor} from '../setup/fixtures';
import {resetDeployment} from '../setup/reset-deployment';
import {syntheticConfluenceArchive} from './fixtures/synthetic';

contract('BLOCK-013', 'native block writes validate rendering source and incumbent formats keep equation and diagram text', async () => {
  await resetDeployment();
  const {workspaceId} = await seedWorkspace();
  const {memberId} = await seedMember(workspaceId, {role: 'owner', email: 'equations-owner@slate.test', displayName: 'Equation owner', isSetupOwner: true});
  const api = createApi(), cookie = await sessionFor(memberId, {freshProof: true});
  const request = (method: string, path: string, body?: unknown) => api.request(
    `https://slate.test/api${path}`,
    {method, headers: {cookie, origin: 'https://slate.test', 'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)},
    env,
  );
  const first = await request('POST', '/workspace/first-run', {
    operationKey: crypto.randomUUID(), workspaceName: 'Engineering', containerName: 'Handbook', pageTitle: 'Equation notes',
  });
  expect(first.status).toBe(200);
  const {value: {pageId}} = await first.json<{value: {pageId: string}}>();
  const {page} = await (await request('GET', `/pages/${pageId}`)).json<{page: {revisionId: string}}>();
  const id = crypto.randomUUID();
  const save = (blockType: string, content: unknown) => request('PUT', `/pages/${pageId}/blocks`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: page.revisionId, blocks: [{id, blockType, content, treePosition: 'a'}],
  });
  for (const [blockType, content] of [
    ['equation', {source: 42}],
    ['mermaid', {source: 'flowchart LR\nA --> B', rendered: '<svg/>'}],
    ['paragraph', {text: [{equation: true, text: 'x\ny'}]}],
  ] as const) {
    const rejected = await save(blockType, content);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({code: 'INVALID_BLOCK'});
  }
  const source = String.raw`\begin{matrix}a & b \\ c & d\end{matrix}`;
  expect((await save('equation', {source})).status).toBe(200);
  const saved = await (await request('GET', `/pages/${pageId}`)).json<{blocks: {id: string; content: unknown; revisionId: string}[]}>();
  expect(saved.blocks).toEqual([expect.objectContaining({id, blockType: 'equation', content: {source}})]);
  const rejected = await request('PATCH', `/pages/${pageId}/blocks/${id}`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: saved.blocks[0]!.revisionId, content: {source: 'x'.repeat(2001)},
  });
  expect(rejected.status).toBe(400);
  expect((await (await request('GET', `/pages/${pageId}`)).json<{blocks: unknown[]}>()).blocks).toEqual(saved.blocks);

  const otherWorkspace = await seedWorkspace();
  const otherOwner = await seedMember(otherWorkspace.workspaceId, {role: 'owner', email: 'outside-equations@slate.test', displayName: 'Other workspace owner'});
  const outsideCookie = await sessionFor(otherOwner.memberId);
  for (const format of ['markdown', 'docx']) {
    const forbidden = await api.request('https://slate.test/api/exports/readable', {
      method: 'POST', headers: {cookie: outsideCookie, origin: 'https://slate.test', 'content-type': 'application/json'},
      body: JSON.stringify({scope: 'page', id: pageId, format}),
    }, env);
    expect(forbidden.status).toBe(401);
  }

  const functionSource = String.raw`f: X \to Y`;
  const notion = parseImport('notion-workspace', {
    name: 'notion-equations.zip',
    bytes: zipSync({'Equations 11111111-1111-1111-1111-111111111111.md': strToU8(`# Equations\n\n$$${functionSource}$$\n\n$$\n${source}\n$$\n`)}),
  });
  expect(notion.pages[0]?.blocks).toEqual([
    expect.objectContaining({kind: 'equation', text: functionSource}),
    expect.objectContaining({kind: 'equation', text: source}),
  ]);

  const diagram = 'flowchart LR\n  A["a < b & c"] --> B[Review]\n';
  const macro = (language: string, code: string) => `<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">${language}</ac:parameter><ac:plain-text-body><![CDATA[${code}]]></ac:plain-text-body></ac:structured-macro>`;
  const files = unzipSync(syntheticConfluenceArchive());
  const macros = (macro('latex', source) + macro('mermaid', diagram)).replaceAll(']]>', ']]]]><![CDATA[>');
  files['entities.xml'] = strToU8(strFromU8(files['entities.xml']!).replace('<h1>Overview</h1>', `<h1>Overview</h1>${macros}`));
  const confluence = parseImport('confluence-space', {name: 'confluence-code.zip', bytes: zipSync(files)});
  const blocks = confluence.pages.find(item => item.title === 'Overview')?.blocks ?? [];
  expect(blocks.filter(block => block.kind === 'equation' || block.kind === 'mermaid').map(block => [block.kind, block.text])).toEqual([
    ['equation', source], ['mermaid', diagram],
  ]);

  const equation = String.raw`\underline{x}+\cancel{y}\in\mathbb{R}`;
  const mixedLines = 'flowchart LR\r\n  A --> B\r';
  const inline = String.raw` \text{\$ < &} `;
  const payloads: Pick<BlockView, 'blockType' | 'content'>[] = [
    {blockType: 'code', content: {language: 'latex', code: source}},
    {blockType: 'equation', content: {source: '\n' + source + '\n```\n'}},
    {blockType: 'mermaid', content: {source: mixedLines}},
    {blockType: 'list', content: {variant: 'toggle', items: [{id: 'item', text: [{text: 'See details'}], detail: [{text: inline, equation: true}]}]}},
  ];
  const markdownBlocks: BlockView[] = payloads.map((block, index) => ({...block, id: String(index), pageId, parentBlockId: null, treePosition: String(index), revisionId: 'fixture'}));
  const markdown = parseImport('markdown', {name: 'equations.md', bytes: strToU8(markdownDocument('Equations', markdownBlocks))});
  const restored = importBlocks(markdown.pages[0]!.blocks, (_kind, value) => value, []);
  expect(restored.slice(1).map(block => [block.blockType, block.content])).toEqual([
    ['code', {language: 'latex', code: source}],
    ['equation', {source: '\n' + source + '\n```\n'}],
    ['mermaid', {source: mixedLines}],
    ['list', expect.objectContaining({variant: 'bulleted'})],
    ['paragraph', {text: [{equation: true, text: inline}]}],
  ]);

  const math = wordEquation(equation, true);
  expect(math).toContain('<m:barPr><m:pos m:val="bot"/>');
  expect(math).toContain('<m:strikeBLTR m:val="1"/>');
  expect(math).toContain('<m:scr m:val="double-struck"/>');
  const word = parseImport('docx', {name: 'equations.docx', bytes: zipSync({
    'word/document.xml': strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="${mathNamespace}"><w:body><w:p>${math}</w:p></w:body></w:document>`),
  })});
  expect(word.pages[0]?.blocks[0]?.text).toBe('x+y∈R');
  expect(word.report.unmapped).toEqual([expect.objectContaining({label: 'Word equations were imported as text; their mathematical structure was dropped', detail: '1'})]);

  const published = renderPublicDocument({slug: 'equations', properties_json: JSON.stringify({title: 'Equations'}), body_json: JSON.stringify([
    {...markdownBlocks[1], content: {source: equation}},
    {...markdownBlocks[2], content: {source: diagram}},
    {...markdownBlocks[2], id: 'inline', blockType: 'paragraph', content: {text: [{text: 'x_1', equation: true}]}},
  ])});
  expect(published.match(/<math /g)).toHaveLength(2);
  expect(published).toMatch(/<svg [^>]*>.*Review/s);
  expect(published).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
});
