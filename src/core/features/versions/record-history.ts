import type { FeatureContext } from "../../app/feature-context";
import type { RecordHistoryEntry } from "./ui/types";

/** Call only after checking current read access to the record. */
export async function listRecordHistory(ctx: FeatureContext, kind: "container" | "template" | "comment-thread", id: string) {
  const table = kind === "template" ? "structured_revisions" : "record_revisions";
  const author = kind === "template" ? "actor_member_id" : "author_member_id";
  const ordinal = kind === "template" ? "NULL" : "r.ordinal";
  const rows = await ctx.db.prepare(`
    SELECT r.id, r.created_at AS createdAt, r.${author} AS authorMemberId,
      COALESCE(m.display_name, 'Former member') AS authorDisplayName,
      ${ordinal} AS ordinal,
      COALESCE(r.origin, (
        SELECT CASE WHEN r.entity_kind='comment-thread' AND a.action='comments.create' AND EXISTS (
          SELECT 1
          FROM comments c
          WHERE c.thread_id=r.entity_id AND c.parent_comment_id IS NOT NULL
            AND c.id=CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json, '$.commentId') END
        ) THEN 'comments.reply' ELSE a.action END
        FROM activity_entries a
        WHERE a.workspace_id=r.workspace_id AND a.target_kind=r.entity_kind
          AND a.target_id=r.entity_id AND a.occurred_at=r.created_at
          AND CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json, '$.revisionId') END=r.id
        ORDER BY a.id DESC LIMIT 1
      ), 'unknown') AS origin
    FROM ${table} r
    LEFT JOIN members m ON m.id=r.${author} AND m.workspace_id=r.workspace_id
    WHERE r.workspace_id=? AND r.entity_kind=? AND r.entity_id=?
    ORDER BY r.created_at DESC, r.id DESC
  `).bind(ctx.actor.workspaceId, kind, id).all<RecordHistoryEntry>();
  return { items: rows.results };
}
