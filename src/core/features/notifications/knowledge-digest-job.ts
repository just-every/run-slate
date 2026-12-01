import { unopenedSinceSql } from '../analytics/last-open';
import { publishedImportContainerSql } from '../imports/publication';
import { latestVerificationSql, verificationStateSql } from '../page-status/state';
import { pageReadableSql } from './creation-access';
import { knowledgeDigestConsumer, knowledgeDigestEvent } from './knowledge-digest-types';

const day = 86_400_000;

/** The first successful tick of the UTC week prepares a private inbox snapshot. */
export async function deliverKnowledgeDigest(db: D1Database, now: string) {
  const date = new Date(now);
  date.setUTCHours(0, 0, 0, 0);
  const week = date.getTime() - ((date.getUTCDay() + 6) % 7) * day;
  const due = `NOT EXISTS(SELECT 1 FROM core_event_cursors WHERE consumer='${knowledgeDigestConsumer}' AND sequence>=?1)`;
  if (!await db.prepare(`SELECT 1 WHERE ${due}`).bind(week).first()) return;

  // The cursor advances in the same batch as the inbox inserts, including quiet weeks.
  // Recheck it in the write so racing ticks cannot expand or duplicate the snapshot.
  await db.batch([
    db.prepare(`WITH candidates AS MATERIALIZED (
      SELECT p.id,p.workspace_id,p.container_id,owner.id AS owner_id,v.owner_member_id AS verifier_id,
        ${verificationStateSql('p', 'v', '?2')}='lapsed' AS lapsed,
        EXISTS(SELECT 1 FROM verification_rule_flags f JOIN verification_rules r ON r.id=f.rule_id
          WHERE f.page_id=p.id AND f.dismissed_at IS NULL AND r.workspace_id=p.workspace_id) AS flagged,
        (${unopenedSinceSql('p', '?3')}) AS unopened
      FROM pages p JOIN containers c ON c.id=p.container_id AND c.workspace_id=p.workspace_id
      LEFT JOIN members owner ON owner.id=p.owner_member_id AND owner.workspace_id=p.workspace_id
        AND owner.status='active' AND owner.member_kind='member'
      LEFT JOIN page_verifications v ON v.id=${latestVerificationSql('p')}
      WHERE ${due} AND p.deleted_at IS NULL AND p.trashed_at IS NULL AND p.archived_at IS NULL
        AND p.lifecycle IN ('live','live-with-unpublished-changes') AND c.trashed_at IS NULL AND c.archived_at IS NULL
        AND ${publishedImportContainerSql('c.id')}
    ),
    ownership AS (
      SELECT id,workspace_id,owner_id AS recipient,flagged,unopened,0 AS ownerless FROM candidates WHERE owner_id IS NOT NULL
      UNION ALL
      SELECT p.id,p.workspace_id,co.member_id,p.flagged,p.unopened,1
      FROM candidates p JOIN container_owners co ON co.container_id=p.container_id WHERE p.owner_id IS NULL
    ),
    items AS (
      SELECT id,workspace_id,verifier_id AS recipient,'re-verify' AS action FROM candidates WHERE lapsed
      UNION ALL SELECT id,workspace_id,recipient,'review-flag' FROM ownership WHERE flagged
      UNION ALL SELECT id,workspace_id,recipient,'reassign' FROM ownership WHERE ownerless
      UNION ALL SELECT id,workspace_id,recipient,'archive' FROM ownership WHERE unopened
    ),
    readable AS MATERIALIZED (
      SELECT i.* FROM items i JOIN members m ON m.id=i.recipient AND m.workspace_id=i.workspace_id
      WHERE m.status='active' AND m.member_kind='member' AND ${pageReadableSql('m', 'i.id', 'i.workspace_id', '?2')}
    )
    INSERT OR IGNORE INTO notifications(id,workspace_id,recipient_member_id,event,detail_json,created_at,audience)
    SELECT 'knowledge-digest:'||?1||':'||recipient,workspace_id,recipient,'${knowledgeDigestEvent}',
      json_object('knowledgeDigest',json_group_array(json_object('pageId',id,'action',action) ORDER BY action,id)),?2,'direct'
    FROM readable GROUP BY workspace_id,recipient`)
      .bind(week, now, new Date(Date.parse(now) - 180 * day).toISOString()),
    db.prepare(`INSERT INTO core_event_cursors(consumer,sequence) VALUES(?,?)
      ON CONFLICT(consumer) DO UPDATE SET sequence=excluded.sequence WHERE excluded.sequence>sequence`).bind(knowledgeDigestConsumer, week),
  ]);
}
