import { z } from "zod";
import {collaborationReads,collaborationResult} from './reads';
import type { FeatureContext } from '../../app/feature-context';
import { requirePageLevel } from '../sharing/current-access';
import { ApiProblem } from '../../app/problems';
import { readPage } from '../pages/service';
import type { PresencePosition } from './presence';
export async function collaborationSnapshot(ctx: FeatureContext, pageId: string, after = 0) {
    const document = await readPage(ctx, pageId);
    return collaborationForDocument(ctx, document, after);
}
/** The document has already crossed readPage's current access boundary. */
export async function collaborationForDocument(ctx:FeatureContext, document:Awaited<ReturnType<typeof readPage>>, after=0) {
    const rows=await Promise.all(collaborationReads(ctx,document.page.id,after).map(query=>query.all()));
    return collaborationResult(ctx,document,rows);
}
export async function updatePresence(ctx: FeatureContext, pageId: string, sessionId: string, cursor: unknown) {
    await requirePageLevel(ctx, pageId, 'view');
    if (!/^[a-zA-Z0-9_-]{8,100}$/.test(sessionId))
        throw new ApiProblem(400, 'INVALID_SESSION', 'Invalid collaboration session.');
    await ctx.db.prepare('INSERT INTO content_presence (page_id,member_id,session_id,cursor_json,expires_at) VALUES (?,?,?,?,?) ON CONFLICT(page_id,member_id,session_id) DO UPDATE SET cursor_json=excluded.cursor_json,expires_at=excluded.expires_at').bind(pageId, ctx.actor.id, sessionId, JSON.stringify(cursor ?? null), new Date(Date.parse(ctx.now) + 30000).toISOString()).run();
    return { present: true };
}

export async function refreshPresence(ctx: FeatureContext, pageId: string, sessionId: string) {
    await ctx.db.prepare('UPDATE content_presence SET expires_at=? WHERE page_id=? AND member_id=? AND session_id=?').bind(new Date(Date.parse(ctx.now)+30000).toISOString(),pageId,ctx.actor.id,sessionId).run();
}

const blockId = z.string().min(1).max(128);
const offset = z.number().int().min(0).max(10_000_000);
export const presenceUpdate = z.object({
    type: z.literal('presence'),
    active: z.boolean(),
    cursor: z.object({
        blockId, field: offset, anchor: offset, focus: offset,
        x: offset, y: offset,
    }).nullable(),
    viewport: z.object({
        blockId: blockId.nullable(),
        offset: z.number().min(0).max(1),
    }).nullable(),
}).strict();

export async function presencePage(db: D1Database, pageId: string) {
    return db.prepare(`SELECT working_revision_id AS working, published_revision_id AS published,
        locked_at IS NOT NULL OR archived_at IS NOT NULL AS readOnly
        FROM pages WHERE id=? AND trashed_at IS NULL AND deleted_at IS NULL`)
        .bind(pageId).first<{working: string; published: string | null; readOnly: number}>();
}

/** Positions are comparable across revisions only for unchanged blocks. */
export async function sharedPresenceBlocks(db: D1Database, pageId: string, working: string, published: string, positions: PresencePosition[]) {
    const ids = new Set<string>();
    for (const {cursor, viewport} of positions) {
        if (cursor) ids.add(cursor.blockId);
        if (viewport?.blockId) ids.add(viewport.blockId);
    }
    if (!ids.size) return new Set<string>();
    const blocks = await db.prepare(`SELECT r.id AS pageRevision,
        json_extract(block.value,'$.id') AS id, json_extract(block.value,'$.revisionId') AS blockRevision
        FROM page_revisions r, json_each(r.body_json) block
        WHERE r.page_id=? AND r.id IN (?,?) AND r.deleted_at IS NULL
          AND json_extract(block.value,'$.id') IN (SELECT value FROM json_each(?))`)
        .bind(pageId, working, published, JSON.stringify([...ids]))
        .all<{pageRevision: string; id: string; blockRevision: string | null}>();
    const publishedBlocks = new Map(blocks.results
        .filter(block => block.pageRevision === published)
        .map(block => [block.id, block.blockRevision]));
    return new Set(blocks.results
        .filter(block => block.pageRevision === working && block.blockRevision && publishedBlocks.get(block.id) === block.blockRevision)
        .map(block => block.id));
}
