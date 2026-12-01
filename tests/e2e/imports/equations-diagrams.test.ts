import {env} from 'cloudflare:test';
import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {expect} from 'vitest';
import {createApi} from '../../../src/core/app/hono';
import {parseImport} from '../../../src/core/features/imports/index';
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
});
