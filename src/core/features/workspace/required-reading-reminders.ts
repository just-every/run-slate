import type { FeatureContext } from '../../app/feature-context';
import { pageReadableSql } from '../notifications/creation-access';

/** The inbox insert and processed marker commit together, serializing with acknowledgment. */
export async function dispatchRequiredReadingReminders(ctx: FeatureContext, scheduledAt: string) {
  const { db, actor, now } = ctx;
  const due = `WITH clock AS (SELECT ? AS workspace_id, ? AS cutoff),
    due AS MATERIALIZED (
      SELECT a.id, a.workspace_id, a.page_id, r.member_id
      FROM required_reading_assignments a
      JOIN required_reading_recipients r ON r.assignment_id=a.id
      JOIN clock ON clock.workspace_id=a.workspace_id
      WHERE a.due_at<=clock.cutoff AND a.reminders_paused=0
        AND r.acknowledgment_revision_id IS NULL AND r.reminder_handled=0
    )`;
  await db.batch([
    db.prepare(`${due}
      INSERT INTO notifications(id,workspace_id,recipient_member_id,source_page_id,event,detail_json,created_at,audience)
      SELECT 'required-reading-reminder:' || d.id || ':' || d.member_id, d.workspace_id, d.member_id,
        d.page_id, 'required-reading-reminder', json_object('readingAssignmentId', d.id), delivery.at, 'direct'
      FROM due d JOIN members m ON m.id=d.member_id AND m.workspace_id=d.workspace_id
      CROSS JOIN (SELECT ? AS at) delivery
      WHERE m.status='active' AND m.member_kind='member' AND ${pageReadableSql('m', 'd.page_id', 'd.workspace_id', 'delivery.at')}`)
      .bind(actor.workspaceId, scheduledAt, now),
    db.prepare(`${due}
      UPDATE required_reading_recipients SET reminder_handled=1
      WHERE (assignment_id,member_id) IN (SELECT id,member_id FROM due)`)
      .bind(actor.workspaceId, scheduledAt),
  ]);
}
