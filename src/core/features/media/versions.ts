import { createHash } from 'node:crypto';
import type { FeatureContext } from '../../app/feature-context';
import { ApiProblem } from '../../app/problems';
import type { AttachmentDisplay, BlockView } from '../../shared/api/content';

export interface MediaRow {
    id: string;
    page_id: string | null;
    storage_key: string;
    original_name: string;
    content_type: string;
    size_bytes: number;
    created_at: string;
    attachment_version: number;
    content_sha256: string | null;
    uploaded_by_member_id: string | null;
    version_note: string | null;
}

export type AttachmentVersions = Record<string, number>;

export function mediaVersion(value: string | undefined) {
    if (value === undefined) return undefined;
    const number = Number(value);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number))
        throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    return number;
}

export function versionUrl(id: string, version: number, revision?: string) {
    const query = new URLSearchParams({ version: String(version) });
    if (revision) query.set('revision', revision);
    return `/api/media/${encodeURIComponent(id)}?${query}`;
}

export function attachmentRoot(ctx: FeatureContext, id: string) {
    return ctx.db.prepare('SELECT * FROM files WHERE workspace_id=? AND id=? AND attachment_id IS NULL AND deleted_at IS NULL')
        .bind(ctx.actor.workspaceId, id).first<MediaRow>();
}

export function attachmentFile(db: D1Database, workspaceId: string, pageId: string, id: string, version?: number) {
    return db.prepare(`SELECT * FROM files WHERE COALESCE(attachment_id,id)=? AND workspace_id=? AND page_id=?
        AND deleted_at IS NULL AND (? IS NULL OR attachment_version=?) ORDER BY attachment_version DESC LIMIT 1`)
        .bind(id, workspaceId, pageId, version ?? null, version ?? null).first<MediaRow>();
}

function attachmentDisplay(id: string, file: MediaRow, url: string, historical: boolean, currentVersion: number): AttachmentDisplay {
    return { id, name: file.original_name, contentType: file.content_type, sizeBytes: file.size_bytes, version: file.attachment_version, url, historical, currentVersion };
}

export async function fileHash(files: R2Bucket, file: MediaRow) {
    if (file.content_sha256) return file.content_sha256;
    // Files created before version history have no persisted digest.
    const object = await files.get(file.storage_key);
    if (!object) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    const hash = createHash('sha256');
    const reader = object.body.getReader();
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            hash.update(chunk.value);
        }
    } finally { reader.releaseLock(); }
    return hash.digest('hex');
}

export function storedSource(block: BlockView) {
    if (block.blockType !== 'media') return undefined;
    const source = (block.content as { source?: { url?: string; fileId?: string } | null }).source;
    const local = /^\/api\/media\/([^/?#]+)(?:\?version=([1-9]\d*))?$/.exec(source?.url ?? '');
    if (!local) return undefined;
    let id: string;
    try { id = decodeURIComponent(local[1]!); } catch { return undefined; }
    if (source?.fileId && source.fileId !== id) return undefined;
    const pin = local[2] ? Number(local[2]) : undefined;
    if (pin !== undefined && !Number.isSafeInteger(pin)) return undefined;
    return { id, pin };
}

export function bodyExposesVersion(blocks: BlockView[], id: string, selected: number, version: number) {
    if (version > selected) return false;
    return blocks.some(block => {
        const source = storedSource(block);
        return source?.id === id && (source.pin ?? selected) === version;
    });
}

/** Add presentation metadata without modifying the canonical block or its write token. */
export async function projectAttachmentVersions(db: D1Database, workspaceId: string, pageId: string, blocks: BlockView[], versions: AttachmentVersions, revision?: string) {
    const requested = blocks.flatMap(block => {
        const source = storedSource(block);
        if (!source) return [];
        const latest = versions[source.id] ?? 1;
        return source.pin !== undefined && source.pin > latest ? [] : [{ blockId: block.id, id: source.id, version: source.pin ?? latest }];
    });
    if (!requested.length) return blocks;
    const rows = (await db.prepare(`SELECT f.*,json_extract(r.value,'$.blockId') AS block_id FROM json_each(?) r
        JOIN files f ON COALESCE(f.attachment_id,f.id)=json_extract(r.value,'$.id')
          AND f.attachment_version=json_extract(r.value,'$.version')
        WHERE f.workspace_id=? AND f.page_id=? AND f.deleted_at IS NULL`)
        .bind(JSON.stringify(requested), workspaceId, pageId).all<MediaRow & { block_id: string }>()).results;
    const files = new Map(rows.map(row => [row.block_id, row]));
    return blocks.map(block => {
        const file = files.get(block.id);
        if (!file) return block;
        const source = storedSource(block)!;
        return { ...block, attachment: attachmentDisplay(source.id, file, versionUrl(source.id, file.attachment_version, revision), !!revision, versions[source.id] ?? 1) };
    });
}
