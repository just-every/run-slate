import type { FeatureContext } from "../../app/feature-context";
import { ApiProblem } from "../../app/problems";
import type { DeletedStructuredItem } from "../../shared/api/structured-tombstone";
import { resolveCurrentAccessMany } from "../sharing/current-access";
import { openRecord } from "./records";
import { database, fields, requireRecordDatabase } from "./repository";
import { listViews } from "./views";

/** Older record tombstones can use the database ID retained on their erased page. */
async function deletedItem(ctx: FeatureContext, id: string, pageId?: string): Promise<DeletedStructuredItem | undefined> {
  const row = pageId === undefined
    ? await ctx.db.prepare(`SELECT page_id AS pageId, page_id AS databasePageId, deleted_at AS deletedAt
        FROM content_tombstones WHERE workspace_id=? AND database_id=?`)
      .bind(ctx.actor.workspaceId, id).first<{ pageId: string; databasePageId: string; deletedAt: string }>()
    : await ctx.db.prepare(`WITH address AS (
        SELECT t.page_id, t.workspace_id, t.deleted_at,
          COALESCE(t.record_database_id, CASE WHEN p.page_kind='record' THEN p.database_id END) AS database_id
        FROM content_tombstones t JOIN pages p ON p.id=t.page_id AND p.workspace_id=t.workspace_id
        WHERE t.workspace_id=? AND t.page_id=? AND p.deleted_at IS NOT NULL
      )
      SELECT a.page_id AS pageId, COALESCE(d.page_id, parent.page_id) AS databasePageId, a.deleted_at AS deletedAt
      FROM address a
      LEFT JOIN databases d ON d.workspace_id=a.workspace_id AND d.id=a.database_id
      LEFT JOIN content_tombstones parent ON parent.workspace_id=a.workspace_id AND parent.database_id=a.database_id
      WHERE a.database_id=?`)
      .bind(ctx.actor.workspaceId, pageId, id).first<{ pageId: string; databasePageId: string | null; deletedAt: string }>();
  if (!row?.databasePageId) return;
  // A record address is readable only if the member can also read its database.
  const access = await resolveCurrentAccessMany(ctx, [...new Set([row.pageId, row.databasePageId])], {
    includeDeleted: true,
    includeTrashed: true,
  });
  if (!access.get(row.pageId)?.decision.allowed || !access.get(row.databasePageId)?.decision.allowed) return;
  return { tombstone: { kind: pageId === undefined ? "database" : "record", deletedAt: row.deletedAt } };
}

async function withDeletedAddress<T>(ctx: FeatureContext, id: string, pageId: string | undefined, read: () => Promise<T>) {
  try {
    return await read();
  } catch (cause) {
    if (!(cause instanceof ApiProblem) || cause.status !== 404) throw cause;
    const deleted = await deletedItem(ctx, id, pageId);
    if (deleted) return deleted;
    throw new ApiProblem(404, "NOT_FOUND", "Not found.");
  }
}

/** Keep the existing API error contract for callers expecting a live document. */
export function requireLiveStructuredItem<T>(item: T | DeletedStructuredItem): T {
  if (typeof item === "object" && item !== null && "tombstone" in item) {
    const { kind, deletedAt } = (item as DeletedStructuredItem).tombstone;
    throw new ApiProblem(404, "PAGE_ERASED", "This record was permanently deleted.", { kind, deletedAt });
  }
  return item as T;
}

/** A database with its fields and saved views: `GET /api/databases/:id`, and the first render of its address. */
export async function readDatabase(ctx: FeatureContext, id: string) {
  return withDeletedAddress(ctx, id, undefined, async () => ({
    database: await database(ctx, id), fields: await fields(ctx, id), views: await listViews(ctx, id),
  }));
}

/** One record of one database: `GET /api/databases/:id/records/:pageId`, and the first render of its address. */
export async function readRecord(ctx: FeatureContext, databaseId: string, pageId: string) {
  return withDeletedAddress(ctx, databaseId, pageId, async () => {
    await requireRecordDatabase(ctx, databaseId, pageId);
    return openRecord(ctx, pageId);
  });
}
