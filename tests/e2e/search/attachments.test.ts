import { env } from 'cloudflare:test';
import { strToU8, zipSync } from 'fflate';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import seed from '../../../seed.json';
import { SearchResults } from '../../../src/core/features/search/ui/workspace/SearchResults';
import { searchFixture } from './route-fixture';

const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const word = zipSync({
  '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Word context: Cobalt </w:t></w:r><w:r><w:t>orchard &amp; vines.</w:t></w:r></w:p></w:body></w:document>'),
});

test('Attachment body search follows page access and attachment removal', async () => {
  const {find, mutate, request} = await searchFixture(env.DB);
  const op = () => ({operationKey: crypto.randomUUID()});
  const title = 'Field notes';
  const created = await mutate('/pages', {...op(), containerId: 'c', title});
  expect(created.status, JSON.stringify(created.data)).toBe(200);
  const pageId = created.data.value.pageId;
  const fixtures = [
    {name: 'notes.docx', type: wordType, body: word, phrase: 'cobalt orchard & vines', excerpt: 'Word context: Cobalt orchard & vines.'},
    {name: 'notes.txt', type: 'text/plain', body: 'Plain context: velvet fern. ' + 'x'.repeat(seed.limits.attachmentTextBytes) + ' Hidden suffix.', phrase: 'velvet fern', excerpt: 'Plain context: velvet fern.'},
    {name: 'notes.md', type: 'text/markdown', body: '# Markdown context\nIvory juniper.', phrase: 'ivory juniper', excerpt: '# Markdown context Ivory juniper.'},
    {name: 'notes.csv', type: 'text/csv', body: 'plot,description\n7,amber willow', phrase: 'amber willow', excerpt: 'plot,description 7,amber willow'},
  ];
  const files = [];
  for (const fixture of fixtures) {
    const form = new FormData();
    form.set('operationKey', op().operationKey);
    form.set('pageId', pageId);
    form.set('file', new File([fixture.body as string | Uint8Array<ArrayBuffer>], fixture.name, {type: fixture.type}));
    const response = await request('/media', 'owner', {method: 'POST', body: form});
    expect(response.status, await response.clone().text()).toBe(200);
    files.push({...fixture, ...(await response.json<any>()).value});
    expect((await find(fixture.phrase, 'owner')).data.total).toBe(0);
  }
  const blocks = files.map((file, index) => ({
    id: crypto.randomUUID(), blockType: 'media', treePosition: String(index),
    content: {kind: 'file', source: {fileId: file.id, url: file.url, name: file.name}, caption: '', alt: ''},
  }));
  const attached = await mutate(`/pages/${pageId}/blocks`, {...op(), expectedRevisionId: created.data.receipt.revisionId, blocks}, 'PUT');
  expect(attached.status, JSON.stringify(attached.data)).toBe(200);

  for (const file of files) {
    const query = `"${file.phrase}"`;
    const result = await find(query);
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    expect(result.data.total).toBe(1);
    expect(result.data.facets).toEqual({kind: {attachment: 1}, container: {c: 1}, status: {}});
    expect(result.data.items[0]).toMatchObject({
      id: file.id, kind: 'attachment', title: file.name, pageId, parentTitle: title, parentHref: `/app/pages/${pageId}`,
      href: file.url, highlights: [file.phrase], attachmentTextStatus: file.type === 'text/plain' ? 'partial' : 'indexed',
    });
    expect(result.data.items[0].snippet).toContain(file.excerpt);
    if (file.type === wordType) {
      const html = renderToStaticMarkup(createElement(SearchResults, {
        items: result.data.items, spaceName: () => 'Collection', statusLabel: () => undefined,
      }));
      expect(html).toContain('<mark>Cobalt orchard &amp; vines</mark>');
      expect(html).toContain(`<a href="/app/pages/${pageId}">${title}</a>`);
    }
    const download = await request(result.data.items[0].href.slice('/api'.length), 'reader');
    expect(download.status).toBe(200);
    const expectedBytes = typeof file.body === 'string' ? strToU8(file.body) : file.body;
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(expectedBytes);

    const denied = await find(query, 'denied');
    expect(denied.status).toBe(200);
    const {filters, ...results} = denied.data;
    expect(results).toEqual({total: 0, items: [], facets: {kind: {}, container: {}, status: {}}});
  }
  expect((await find('type:attachments')).data.total).toBe(4);
  expect((await find('"hidden suffix"')).data.total).toBe(0);

  const removed = await mutate(`/pages/${pageId}/blocks`, {...op(), expectedRevisionId: attached.data.receipt.revisionId, blocks: blocks.slice(1)}, 'PUT');
  expect(removed.status, JSON.stringify(removed.data)).toBe(200);
  for (const actor of ['owner', 'reader']) {
    expect((await find('"cobalt orchard & vines"', actor)).data).toMatchObject({total: 0, items: []});
    expect((await find('"ivory juniper"', actor)).data.total).toBe(1);
  }

  const workspace = await (await request('/workspace')).json<any>();
  const policy = await mutate('/workspace', {
    ...op(), expectedRevisionId: workspace.revisionId, name: workspace.name, mark: workspace.mark,
    description: workspace.description, guestAccess: workspace.guestAccess,
    publicLinkAccess: workspace.publicLinkAccess, anonymousAccess: workspace.anonymousAccess,
    policies: {...workspace.policies, 'page.lifecycle.v1': 'draft-then-publish'},
  }, 'PUT');
  expect(policy.status, JSON.stringify(policy.data)).toBe(200);
  const renamedTitle = 'Revised field notes';
  const renamed = await mutate(`/pages/${pageId}`, {
    ...op(), expectedRevisionId: removed.data.receipt.revisionId, properties: {title: renamedTitle},
  }, 'PATCH');
  expect(renamed.status, JSON.stringify(renamed.data)).toBe(200);
  const revised = await mutate(`/pages/${pageId}/blocks`, {
    ...op(), expectedRevisionId: renamed.data.receipt.revisionId, blocks: [blocks[0], blocks[1], blocks[3]],
  }, 'PUT');
  expect(revised.status, JSON.stringify(revised.data)).toBe(200);
  const wordQuery = '"cobalt orchard & vines"';
  const markdownQuery = '"ivory juniper"';
  expect((await find(wordQuery, 'owner')).data.items[0]).toMatchObject({parentTitle: renamedTitle});
  expect((await find(wordQuery, 'reader')).data).toMatchObject({total: 0, items: []});
  expect((await find(markdownQuery, 'reader')).data.items[0]).toMatchObject({parentTitle: title});
  expect((await find(markdownQuery, 'owner')).data.total).toBe(0);

  const published = await mutate(`/pages/${pageId}/publish`, {...op(), expectedRevisionId: revised.data.receipt.revisionId});
  expect(published.status, JSON.stringify(published.data)).toBe(200);
  expect((await find(wordQuery, 'reader')).data.items[0]).toMatchObject({parentTitle: renamedTitle});
  expect((await find(markdownQuery, 'reader')).data.total).toBe(0);
});
