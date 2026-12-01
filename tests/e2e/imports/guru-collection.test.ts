import { env } from 'cloudflare:test';
import { guruCollection } from './fixtures/guru';
import { expect, it } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { resetDatabase } from '../setup/reset-database';

it('IMP-008 — reviews a Guru collection ZIP and verifies a card only on its opened Slate revision', async () => {
  await resetDatabase(env.DB);
  const { workspaceId } = await seedWorkspace();
  const owner = await seedMember(workspaceId, { email: 'owner@guru-import.test', displayName: 'Slate Owner', role: 'owner', isSetupOwner: true });
  const mapped = await seedMember(workspaceId, { email: 'taylor@guru-import.test', displayName: 'Taylor Slate', role: 'member' });
  const foreignWorkspace = await seedWorkspace();
  const foreign = await seedMember(foreignWorkspace.workspaceId, { email: 'outside@guru-import.test', displayName: 'Outside', role: 'owner' });
  const [cookie, mappedCookie, foreignCookie] = await Promise.all([sessionFor(owner.memberId), sessionFor(mapped.memberId), sessionFor(foreign.memberId)]);
  const app = createApi();
  const request = (path: string, body?: unknown, as = cookie, method = body === undefined ? 'GET' : 'POST') =>
    app.request(`https://slate.example/api${path}`, {
      method, headers: { Cookie: as, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
  const json = async (response: Response, status = 200) => {
    const result = await response.json() as any;
    expect(response.status, JSON.stringify(result)).toBe(status);
    return result;
  };
  const call = async (path: string, body?: unknown) => json(await request(path, body));
  const op = () => crypto.randomUUID();
  await call('/status', { operationKey: op(), key: 'verified', label: 'Verified', color: '#228855', requiresVerification: true });

  const archive = guruCollection();
  const upload = await json(await app.request('https://slate.example/api/imports/stream', {
    method: 'POST', headers: {
      Cookie: cookie, 'Content-Type': 'application/octet-stream',
      'X-Import-Metadata': encodeURIComponent(JSON.stringify({
        operationKey: op(), format: 'guru-collection', name: 'guru-export.zip', sizeBytes: archive.byteLength,
      })),
    }, body: archive as Uint8Array<ArrayBuffer>,
  }, env));
  const job = `/imports/${upload.id}`;
  const preview = await call(`${job}/run`, {});
  expect(preview).toMatchObject({
    state: 'preview', format: 'guru-collection',
    report: {
      counts: { containers: 1, pages: 6, files: 2 },
      principals: [{ sourceId: 'Taylor Source', kind: 'member', label: 'Taylor Source' }],
      candidates: { members: expect.arrayContaining([{ id: mapped.memberId, label: 'Taylor Slate' }]) },
      warnings: expect.arrayContaining([
        expect.objectContaining({ detail: expect.stringContaining('no reviewed Slate member mapping') }),
        expect.objectContaining({ label: 'Where are the escalation forms?', detail: expect.stringContaining('No Card Manager CSV row matched') }),
      ]),
      unmapped: expect.arrayContaining([
        expect.objectContaining({ sourceId: 'collection.yaml', detail: 'Version, Tags' }),
        expect.objectContaining({ sourceId: 'card-manager.csv', detail: expect.stringContaining('Times Viewed') }),
        expect.objectContaining({ sourceId: 'cards/handoff.yaml', detail: 'ExternalId' }),
        expect.objectContaining({ label: 'On call', detail: expect.stringContaining('section heading') }),
        expect.objectContaining({ label: 'CSV Card ID external has no card in this collection' }),
        expect.objectContaining({ label: 'resources/unused.txt' }),
        expect.objectContaining({ label: 'Archive file was not present', detail: 'https://content.api.getguru.com/files/missing.pdf' }),
      ]),
    },
  });
  const mappings = (targetId: string) => [{ sourceId: 'Taylor Source', kind: 'member', targetId }];
  const refused = await json(await request(`${job}/preview`, { mappings: mappings(foreign.memberId) }), 409);
  expect(refused.code).toBe('IMPORT_MAPPING_UNAVAILABLE');
  const reviewed = await call(`${job}/preview`, { mappings: mappings(mapped.memberId) });
  const idFor = (title: string) => reviewed.report.wouldCreate.find((entry: { label: string }) => entry.label === title).targetId as string;
  const containerId = idFor('Support playbook');
  const parent = idFor('Help desk');
  const nested = idFor('Escalations');
  const admin = idFor('Administration');
  const forms = idFor('Where are the escalation forms?');
  const cardId = idFor('How do I hand off an incident?');
  const otherCardId = idFor('Who is on call?');
  expect((await request(`/pages/${cardId}`)).status).toBe(404);
  const staleApply = await json(await request(`${job}/apply`, { fingerprint: preview.report.fingerprint }), 409);
  expect(staleApply.code).toBe('IMPORT_REVIEW_CHANGED');
  let result = await call(`${job}/apply`, { fingerprint: reviewed.report.fingerprint });
  for (let attempt = 0; result.state !== 'completed' && attempt < 30; attempt++) result = await call(`${job}/resume`, {});
  expect(result.state).toBe('completed');
  const original = await request(`${job}/original`);
  expect(original.status).toBe(200);
  expect(new Uint8Array(await original.arrayBuffer())).toEqual(archive);

  const tree = await call(`/pages?containerId=${containerId}`);
  expect(tree.items.filter((page: { parentPageId: string | null }) => page.parentPageId === null).map((page: { id: string }) => page.id)).toEqual([admin, forms, parent]);
  expect(await call(`/pages/${forms}`)).toMatchObject({ page: { pageKind: 'card' }, properties: { ownerMemberId: null } });
  expect(await call(`/status/page/${forms}`)).toEqual({ verification: null, importedGuru: {} });
  expect(tree.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: parent, parentPageId: null, pageKind: 'page' }),
    expect.objectContaining({ id: nested, parentPageId: parent, pageKind: 'page' }),
    expect.objectContaining({ id: cardId, parentPageId: nested, pageKind: 'card' }),
    expect.objectContaining({ id: otherCardId, parentPageId: nested, pageKind: 'card' }),
  ]));
  const pagePath = `/pages/${cardId}`;
  const statusPath = `/status/page/${cardId}`;
  const card = await call(pagePath);
  expect(card).toMatchObject({
    page: { id: cardId, pageKind: 'card' },
    properties: { ownerMemberId: mapped.memberId, statusKey: null, labels: ['Support'] },
  });
  expect(JSON.stringify(card.blocks)).toContain(`/app/pages/${otherCardId}`);
  expect(JSON.stringify(card.blocks)).toContain(`/app/pages/${nested}`);
  expect(card.blocks).toContainEqual(expect.objectContaining({ blockType: 'media', content: expect.objectContaining({
    kind: 'image', alt: 'Escalation chart', source: expect.objectContaining({ name: 'escalation chart.png' }),
  }) }));
  const otherCard = await call(`/pages/${otherCardId}`);
  expect(otherCard.properties.ownerMemberId).toBe(mapped.memberId);
  expect(JSON.stringify(otherCard.blocks)).toContain('/api/media/');
  expect(JSON.stringify(otherCard.blocks)).toContain(`/app/pages/${cardId}`);
  expect(JSON.stringify(otherCard.blocks)).toContain('https://content.api.getguru.com/files/missing.pdf');
  const importedGuru = { verifier: 'Taylor Source', verifiedBy: 'Casey Source', verifiedAt: '2026-09-18', interval: '30 days', trustState: 'Trusted' };
  expect(await call(statusPath)).toEqual({ verification: null, importedGuru });
  expect(await call(`/status/page/${otherCardId}`)).toMatchObject({ verification: null, importedGuru: { interval: '90 days', sourceOwner: 'Taylor Source', trustState: 'Needs verification' } });
  expect((await request(statusPath, undefined, mappedCookie)).status).toBe(404);
  for (const path of [pagePath, statusPath, job, `${job}/original`]) {
    expect((await request(path, undefined, foreignCookie)).status).toBe(401);
  }
  await call('/sharing', {
    operationKey: op(), targetKind: 'page', targetId: cardId,
    principalKind: 'member', principalId: mapped.memberId, level: 'edit',
  });
  const openedByMember = await json(await request(pagePath, undefined, mappedCookie));
  const verify = (attestRevisionId: string) => request(statusPath, {
    operationKey: op(), statusKey: 'verified', expectedRevisionId: openedByMember.page.revisionId, attestRevisionId, expiresInDays: 7,
  }, mappedCookie);
  const unopened = await json(await verify(card.workingRevisionId), 409);
  expect(unopened.code).toBe('REVISION_NOT_OPENED');
  await json(await request(`${pagePath}/open`, { operationKey: op(), revisionId: card.workingRevisionId }, mappedCookie));
  const outdated = await json(await verify(op()), 409);
  expect(outdated.code).toBe('EXACT_REVISION_REQUIRED');
  expect(await call(statusPath)).toEqual({ verification: null, importedGuru });

  const verified = await json(await verify(card.workingRevisionId));
  expect(await call(statusPath)).toMatchObject({
    importedGuru,
    verification: { state: 'current', revision_id: card.workingRevisionId, verified_by_member_id: mapped.memberId },
  });
  await json(await request(pagePath, {
    operationKey: op(), expectedRevisionId: verified.receipt.revisionId, properties: { title: 'Updated incident handoff' },
  }, cookie, 'PATCH'));
  expect(await call(statusPath)).toMatchObject({
    importedGuru,
    verification: { state: 'changed', current: false, revision_id: card.workingRevisionId },
  });
  expect((await call(`/status/page/${otherCardId}`)).verification).toBeNull();
});
