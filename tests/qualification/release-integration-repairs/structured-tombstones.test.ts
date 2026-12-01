import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import { archivePage, permanentDeletePage } from '../../../src/core/features/archive/service';
import { readDatabase, readRecord } from '../../../src/core/features/databases/reads';
import { createDatabase, createRecord } from '../../../src/core/features/databases/service';
import { decodeArchive } from '../../../src/core/features/portability/archive';
import { exportWorkspace, restoreWorkspace } from '../../../src/core/features/portability/service';
import { seedContainer, seedContainerGrant, seedPageGrant } from '../../e2e/setup/fixtures';
import { fixture, reset } from '../authority/fixture';

test('LINK-002 — legacy record addresses and new structured tombstones survive archive restore', async () => {
  await reset();
  const source = await fixture();
  const { containerId } = await seedContainer(source.workspaceId, { ownerMemberId: source.owner, visibility: 'default' });
  await seedContainerGrant(containerId, { principalKind: 'member', principalId: source.owner, level: 'full' });
  const createRegister = async (title: string) => (await createDatabase(source.context(), {
    operationKey: crypto.randomUUID(), containerId, title,
  })).value;
  const addRecord = async (databaseId: string, title: string) => (await createRecord(source.context(), databaseId, {
    operationKey: crypto.randomUUID(), title, values: {},
  })).value;
  async function erase(page: { pageId: string; revisionId: string }, confirmedPageIds: string[]) {
    await archivePage(source.context(), page.pageId, {
      operationKey: crypto.randomUUID(), expectedRevisionId: page.revisionId, action: 'trash',
    });
    return (await permanentDeletePage(source.context(), page.pageId, {
      operationKey: crypto.randomUUID(), confirmedPageIds,
    })).receipt.committedAt;
  }

  const live = await createRegister('Still live');
  const legacy = await addRecord(live.id, 'Former legacy record');
  // This member has a grant on the record itself but cannot read the database address.
  await seedPageGrant(legacy.pageId, { principalKind: 'member', principalId: source.reader, level: 'view' });
  const legacyDeletedAt = await erase(legacy, [legacy.pageId]);
  // Migration 0070 leaves its nullable columns empty for already-erased items.
  await env.DB.prepare('UPDATE content_tombstones SET record_database_id=NULL WHERE page_id=?').bind(legacy.pageId).run();

  const deleted = await createRegister('Former register');
  const child = await addRecord(deleted.id, 'Former cascade record');
  const deletedAt = await erase(deleted, [deleted.pageId, child.pageId]);
  const notFound = { status: 404, code: 'NOT_FOUND', message: 'Not found.' };
  async function checkAddresses() {
    await expect(readRecord(source.context(), live.id, legacy.pageId)).resolves.toEqual({ tombstone: { kind: 'record', deletedAt: legacyDeletedAt } });
    await expect(readRecord(source.context(), deleted.id, legacy.pageId)).rejects.toMatchObject(notFound);
    await expect(readDatabase(source.context(), deleted.id)).resolves.toEqual({ tombstone: { kind: 'database', deletedAt } });
    await expect(readRecord(source.context(), deleted.id, child.pageId)).resolves.toEqual({ tombstone: { kind: 'record', deletedAt } });
  }
  await checkAddresses();
  await expect(readRecord(source.context(source.reader), live.id, legacy.pageId)).rejects.toMatchObject(notFound);

  const { id } = await exportWorkspace(source.context());
  const key = await env.DB.prepare('SELECT archive_key FROM federation_exports WHERE id=?').bind(id).first<string>('archive_key');
  const bytes = new Uint8Array(await (await env.FILES.get(key!))!.arrayBuffer());
  const { manifest } = await decodeArchive(bytes);
  const tombstones = [
    { page_id: legacy.pageId, workspace_id: source.workspaceId, deleted_at: legacyDeletedAt, database_id: null, record_database_id: null },
    { page_id: deleted.pageId, workspace_id: source.workspaceId, deleted_at: deletedAt, database_id: deleted.id, record_database_id: null },
    { page_id: child.pageId, workspace_id: source.workspaceId, deleted_at: deletedAt, database_id: null, record_database_id: deleted.id },
  ];
  expect(manifest.tables.content_tombstones).toHaveLength(tombstones.length);
  expect(manifest.tables.content_tombstones).toEqual(expect.arrayContaining(tombstones));
  expect(JSON.stringify(manifest.tables)).not.toMatch(/Former legacy record|Former register|Former cascade record/);

  await reset();
  const target = await fixture({ withReader: false });
  await restoreWorkspace(target.context(), bytes);
  await checkAddresses();
  for (const tombstone of tombstones) {
    expect(await env.DB.prepare('SELECT * FROM content_tombstones WHERE page_id=?').bind(tombstone.page_id).first()).toEqual(tombstone);
  }
  const other = await fixture();
  await expect(readDatabase(other.context(), deleted.id)).rejects.toMatchObject(notFound);
  await expect(readRecord(other.context(), live.id, legacy.pageId)).rejects.toMatchObject(notFound);
  await expect(readRecord(other.context(), deleted.id, child.pageId)).rejects.toMatchObject(notFound);
});
