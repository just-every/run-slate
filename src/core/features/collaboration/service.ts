import { z } from "zod";
import {collaborationReads,collaborationResult} from './reads';
import type { FeatureContext } from '../../app/feature-context';
import { requirePageLevel } from '../sharing/current-access';
import { ApiProblem } from '../../app/problems';
import { readPage } from '../pages/service';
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

/** Readers of a published version can follow its blocks without receiving draft-only positions. */
export async function publishedPresenceBlocks(db: D1Database, pageId: string, revisionId: string) {
    const blocks = await db.prepare(`SELECT json_extract(block.value,'$.id') AS id
        FROM page_revisions r, json_each(r.body_json) block
        WHERE r.page_id=? AND r.id=? AND r.deleted_at IS NULL`)
        .bind(pageId, revisionId).all<{id: string}>();
    return new Set(blocks.results.map(block => block.id));
}
