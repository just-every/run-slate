import { env } from 'cloudflare:test';
import { beforeEach, expect, test } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { resetDeployment } from '../../e2e/setup/reset-deployment';
import { seedWorkspace, seedMember, seedContainer, seedContainerGrant, sessionFor } from '../../e2e/setup/fixtures';

beforeEach(resetDeployment);

test('AI admission refuses Confidential anchors and pinned evidence until the owner grants an exception', async () => {
  const { workspaceId } = await seedWorkspace();
  const { memberId: owner } = await seedMember(workspaceId, { role: 'owner', email: 'owner@slate.test', displayName: 'Alex Owner', isSetupOwner: true });
  const { memberId: reader } = await seedMember(workspaceId, { role: 'member', email: 'reader@slate.test', displayName: 'Morgan Reader' });
  const cookies = { owner: await sessionFor(owner, { freshProof: true }), reader: await sessionFor(reader) };
  const api = createApi();
  const request = (method: string, path: string, actor: keyof typeof cookies, body?: unknown) =>
    api.request('https://slate.test/api' + path, {
      method, headers: { cookie: cookies[actor], origin: 'https://slate.test', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { ...env, SLATE_PROFILE: 'flagship', RER_DEMO: '1' });
  const ok = async (method: string, path: string, body?: unknown) => {
    const response = await request(method, path, 'owner', body);
    const result = await response.json<any>();
    expect(response.status, JSON.stringify(result)).toBe(200);
    return result;
  };
  const createPage = async (title: string, mentionedId?: string) => {
    const { containerId } = await seedContainer(workspaceId, { ownerMemberId: owner, visibility: 'closed' });
    for (const member of [owner, reader]) await seedContainerGrant(containerId, { principalKind: 'member', principalId: member, level: 'full' });
    const { value: { pageId } } = await ok('POST', '/pages', {
      operationKey: crypto.randomUUID(), containerId, title,
      ...(mentionedId ? { blocks: [{ id: crypto.randomUUID(), blockType: 'paragraph', treePosition: 'a',
        content: { text: [{ text: 'Confidential notes', mention: { kind: 'page', id: mentionedId, label: 'Confidential notes' } }] },
      }] } : {}),
    });
    const document = await ok('GET', '/pages/' + pageId);
    return { containerId, pageId, ref: { kind: 'page', sourceId: pageId, revisionId: document.workingRevisionId } };
  };
  const secret = await createPage('Confidential notes'), standard = await createPage('Standard notes', secret.pageId);
  const editSpace = async (aiException: boolean) => {
    const space = await ok('GET', '/containers/' + secret.containerId);
    return ok('PUT', '/governance/spaces/' + secret.containerId, {
      operationKey: crypto.randomUUID(), expectedRevisionId: space.revisionId, classification: 'confidential', publicLinksException: false, aiException,
    });
  };
  await editSpace(false);
  expect((await request('GET', '/pages/' + secret.pageId, 'reader')).status).toBe(200);
  const refusal = await request('GET', '/ai/availability?pageId=' + secret.pageId, 'reader');
  expect(await refusal.json()).toMatchObject({ refusal: 'This space is Confidential. Its policy blocks AI use.' });
  for (const anchor of [secret, standard]) {
    const response = await request('POST', '/ai/ask', 'reader', {
      operationKey: crypto.randomUUID(), pageId: anchor.pageId, question: 'Summarize the notes', refs: [secret.ref],
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'CONFIDENTIAL_AI_FORBIDDEN', message: 'This space is Confidential. Its policy blocks AI use.' });
  }
  const evidence = { refs: [secret.ref] };
  expect(await (await request('POST', '/ai/evidence', 'reader', evidence)).json()).toMatchObject({ items: [{ state: 'unavailable' }] });
  const allowed = await (await request('POST', '/ai/evidence', 'reader', { refs: [standard.ref] })).json<any>();
  expect(allowed.items[0]).toMatchObject({ state: 'available' });
  expect(allowed.items[0].text).toContain('Restricted page');
  expect(allowed.items[0].text).not.toContain('Confidential notes');
  expect(await ok('GET', '/runs')).toEqual({ items: [] });
  await editSpace(true);
  expect(await (await request('POST', '/ai/evidence', 'reader', evidence)).json()).toMatchObject({ items: [{ state: 'available' }] });

  const workspace = await ok('GET', '/governance/workspace');
  await ok('PUT', '/governance/workspace', {
    ...workspace.policy, aiUse: 'owners', operationKey: crypto.randomUUID(), expectedRevisionId: workspace.revisionId,
  });
  const forbidden = await request('POST', '/ai/ask', 'reader', {
    operationKey: crypto.randomUUID(), pageId: secret.pageId, question: 'Summarize the notes', refs: [secret.ref],
  });
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toMatchObject({ code: 'AI_OWNER_REQUIRED' });
});
