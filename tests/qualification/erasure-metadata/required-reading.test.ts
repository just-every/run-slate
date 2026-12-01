import { beforeEach, expect, test } from 'vitest';
import { archivePage, permanentDeletePage } from '../../../src/core/features/archive/service';
import { removeMember } from '../../../src/core/features/workspace/members';
import { saveGroup } from '../../../src/core/features/workspace/groups';
import { dispatchRequiredReadingReminders } from '../../../src/core/features/workspace/required-reading-reminders';
import {
  acknowledgeRequiredReading, assignRequiredReading, listRequiredReading,
  requiredReadingReport, resumeRequiredReadingReminders,
} from '../../../src/core/features/workspace/required-reading';
import { document, fixture, reset } from '../authority/fixture';
import { freshRestore, nativeExport } from './helpers';

beforeEach(reset);

test('CARD-003 — archives retain acknowledgment and reminder state through restore and erasure', async () => {
  const f = await fixture();
  const source = f.context();
  const page = await document(f, 'Reading through restore');
  const group = await saveGroup(source, { operationKey: crypto.randomUUID(), name: 'Crew', memberIds: [f.owner, f.reader] });
  const { value: { id, dueAt } } = await assignRequiredReading(source, {
    operationKey: crypto.randomUUID(), pageId: page.id, groupId: group.receipt.entity.id, days: 3,
  });
  await acknowledgeRequiredReading(f.context(), id, crypto.randomUUID());
  const rows = async (db: D1Database, table: 'required_reading_assignments' | 'required_reading_recipients' | 'notifications') =>
    (await db.prepare(`SELECT * FROM ${table} ORDER BY ${table === 'required_reading_recipients' ? 'member_id' : 'id'}`).all()).results;
  const delivered = async (db: D1Database) => (await rows(db, 'notifications')).filter(item => item.event === 'required-reading-reminder');

  const { bytes, manifest } = await nativeExport(source);
  const assignments = await rows(source.db, 'required_reading_assignments');
  const recipients = await rows(source.db, 'required_reading_recipients');
  expect(manifest.tables.required_reading_assignments).toEqual(assignments);
  expect(manifest.tables.required_reading_recipients).toEqual(recipients);

  const restored = await freshRestore(source, bytes);
  expect(await rows(restored.db, 'required_reading_assignments')).toEqual(assignments.map(row => ({ ...row, reminders_paused: 1 })));
  expect(await rows(restored.db, 'required_reading_recipients')).toEqual(recipients);
  expect(await rows(restored.db, 'notifications')).toEqual(await rows(source.db, 'notifications'));
  expect(await requiredReadingReport(restored, id)).toEqual({ items: [
    { name: 'Owner', acknowledged: true }, { name: 'Reader', acknowledged: false },
  ] });
  expect((await listRequiredReading(restored)).items).toEqual([
    { id, groupName: 'Crew', title: 'Reading through restore', dueAt, remindersPaused: true },
  ]);

  // Set up the re-admitted reader in the restored installation.
  await restored.db.prepare("UPDATE members SET status='active' WHERE id=?").bind(f.reader).run();
  await dispatchRequiredReadingReminders(restored, dueAt);
  expect(await delivered(restored.db)).toEqual([]);
  const operationKey = crypto.randomUUID();
  const resumed = await resumeRequiredReadingReminders(restored, id, operationKey);
  expect(await resumeRequiredReadingReminders(restored, id, operationKey)).toEqual(resumed);
  expect(resumed.value).toEqual({ remindersPaused: false });
  expect((await listRequiredReading(restored)).items[0]?.remindersPaused).toBe(false);
  await dispatchRequiredReadingReminders(restored, dueAt);
  await dispatchRequiredReadingReminders(restored, dueAt);
  expect(await delivered(restored.db)).toMatchObject([{ recipient_member_id: f.reader }]);

  await removeMember(restored, { operationKey: crypto.randomUUID(), memberId: f.reader, erase: true });
  expect(await requiredReadingReport(restored, id)).toEqual({ items: [{ name: 'Owner', acknowledged: true }] });
  expect(await delivered(restored.db)).toEqual([]);
  const revisionId = (await restored.db.prepare('SELECT revision_id FROM pages WHERE id=?').bind(page.id).first<string>('revision_id'))!;
  await archivePage(restored, page.id, { operationKey: crypto.randomUUID(), expectedRevisionId: revisionId, action: 'trash' });
  await permanentDeletePage(restored, page.id, { operationKey: crypto.randomUUID(), confirmedPageIds: [page.id] });
  expect(await rows(restored.db, 'required_reading_assignments')).toEqual([]);
  expect(await rows(restored.db, 'required_reading_recipients')).toEqual([]);
  expect((await rows(restored.db, 'notifications')).filter(item => item.source_page_id === page.id)).toEqual([]);
});
