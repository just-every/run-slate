import { env } from 'cloudflare:test';
import { beforeEach, expect, test } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { resetDeployment } from '../../e2e/setup/reset-deployment';
import { seedWorkspace, seedMember, seedContainer, seedContainerGrant, sessionFor } from '../../e2e/setup/fixtures';
import { consumeIntelligenceJob } from '../../../src/core/features/runs/worker';
import { updateSpaceGovernance } from '../../../src/core/features/governance/settings';
import { fixture as measuredFixture } from './measured-fixture';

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
  const { workspaceId: otherWorkspaceId } = await seedWorkspace();
  const untouched = await ok('GET', '/containers/' + secret.containerId);
  const { memberId: otherOwner } = await seedMember(otherWorkspaceId, { role: 'owner', email: 'owner@other.test', displayName: 'Other Owner' });
  // The HTTP entry admits one installation workspace. Exercise the write
  // boundary with an active owner of a different workspace in the same store.
  await expect(updateSpaceGovernance({
    db: env.DB, files: env.FILES, jobs: env.JOBS, now: new Date().toISOString(),
    actor: { id: otherOwner, workspaceId: otherWorkspaceId, workspaceName: 'Other workspace',
      displayName: 'Other Owner', email: 'owner@other.test', initials: 'OO', role: 'owner' },
  }, secret.containerId, {
    operationKey: crypto.randomUUID(), expectedRevisionId: untouched.revisionId,
    classification: 'confidential', publicLinksException: true, aiException: true,
  })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  expect((await ok('GET', '/containers/' + secret.containerId)).revisionId).toBe(untouched.revisionId);
  expect(untouched.governance).toEqual({ classification: 'standard', publicLinksException: false, aiException: false });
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

test('Confidential methods stop queued AI dispatch and readable exports honor the owner policy', async () => {
  const { workspaceId, owner, reader, page, refs, ask } = await measuredFixture();
  const { containerId } = await seedContainer(workspaceId, { ownerMemberId: owner, visibility: 'closed' });
  for (const member of [owner, reader]) {
    await seedContainerGrant(containerId, { principalKind: 'member', principalId: member, level: 'full' });
  }
  const cookies = { owner: await sessionFor(owner, { freshProof: true }), reader: await sessionFor(reader) };
  const api = createApi();
  const request = (actor: keyof typeof cookies, method: string, path: string, body?: unknown) =>
    api.request('https://slate.test/api' + path, {
      method, headers: { cookie: cookies[actor], origin: 'https://slate.test', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { ...env, SLATE_PROFILE: 'flagship', RER_DEMO: '1' });
  const ownerJson = async (method: string, path: string, body?: unknown) => {
    const response = await request('owner', method, path, body);
    const result = await response.json<any>();
    expect(response.status, JSON.stringify(result)).toBe(200);
    return result;
  };
  const { value: { pageId: methodPage } } = await ownerJson('POST', '/pages', {
    operationKey: crypto.randomUUID(), containerId, title: 'Operations method',
  });
  const { value: method } = await ownerJson('POST', '/skills', {
    operationKey: crypto.randomUUID(), pageId: methodPage, name: 'Operations method',
    definition: { instructions: 'Review the current readiness notes.', refs, audience: [owner, reader],
      tools: ['read-evidence'], effects: [], preconditions: [], successTests: ['Cite source.'], escalations: [], maxCostMicros: 1000000 },
  });
  // This test isolates governance from the measured activation workflow.
  await env.DB.prepare("UPDATE intelligence_skill_versions SET state='active',authority_id=? WHERE id=?")
    .bind(`member:${owner}`, method.revisionId).run();
  const pinned = { ...ask, pageId: page.pageId, skillRevisionId: method.revisionId };
  const queued = await ownerJson('POST', '/ai/ask', pinned);
  expect(queued.value.status).toBe('queued');
  const snapshotPath = `/skills/versions/${method.revisionId}/export`;
  const expectSnapshot = async (actor: keyof typeof cookies) => {
    const response = await request(actor, 'GET', snapshotPath);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(new Uint8Array(await response.arrayBuffer()).slice(0, 2)).toEqual(Uint8Array.of(0x50, 0x4b));
  };
  await expectSnapshot('reader');

  const { revisionId } = await ownerJson('GET', '/containers/' + containerId);
  await ownerJson('PUT', '/governance/spaces/' + containerId, {
    operationKey: crypto.randomUUID(), expectedRevisionId: revisionId,
    classification: 'confidential', publicLinksException: false, aiException: false,
  });
  expect((await request('reader', 'GET', '/skills/' + method.id)).status).toBe(200);
  const blocked = await request('owner', 'POST', '/ai/ask', { ...pinned, operationKey: crypto.randomUUID() });
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toMatchObject({ code: 'CONFIDENTIAL_AI_FORBIDDEN' });
  await consumeIntelligenceJob(env, { kind: 'intelligence.run', runId: queued.value.id, workspaceId });
  const run = await env.DB.prepare('SELECT status,failure_reason,output_json FROM intelligence_runs WHERE id=?').bind(queued.value.id).first();
  expect(run).toMatchObject({ status: 'failed', failure_reason: 'CONFIDENTIAL_AI_FORBIDDEN', output_json: null });
  const stage = await env.DB.prepare("SELECT json_extract(result_json,'$.dispatchStartedAt') AS dispatch FROM intelligence_stages WHERE run_id=?")
    .bind(queued.value.id).first();
  expect(stage).toEqual({ dispatch: null });

  const workspace = await ownerJson('GET', '/governance/workspace');
  await ownerJson('PUT', '/governance/workspace', {
    ...workspace.policy, readableExport: 'owners', operationKey: crypto.randomUUID(), expectedRevisionId: workspace.revisionId,
  });
  const denied = await request('reader', 'GET', snapshotPath);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'EXPORT_OWNER_REQUIRED' });
  await expectSnapshot('owner');
});
