import { createHash } from 'node:crypto';
import { storeImportedSource, sanitizedImportBytes } from './import-source';
import { attachmentFile, attachmentRoot, fileHash, storedSource, versionUrl, type AttachmentVersions, type MediaRow } from './versions';
import { visibleRevisionRow } from '../versions/service';
import type { PageProperties, RevisionRow } from '../pages/types';
import type { BlockView } from '../../shared/api/content';
import { contentPolicy } from '../pages/policy';
import { bodyReferencesFile, propertyReferencesFile, snapshotDisplayAllowed } from './references';
import { contentLimits } from '../editor/limits';
import type { FeatureContext } from '../../app/feature-context';
import { commitOperation,mutationGuard } from '../../app/operations';
import { ApiProblem } from '../../app/problems';
import { createUlid } from '../../shared/ulid';
import { requirePageLevel } from '../sharing/current-access';
import { pageRow, writable, pageGuard, revisionRow, revisionStatement, snapshot, contentEvent, workingRevisionUpdate, workingAttachmentVersions } from '../pages/repository';
import { readPage } from '../pages/service';
import { sanitizeSvg, fileDisposition } from './sanitize';
export interface MediaInput {
    operationKey: string;
    pageId: string;
    name: string;
    contentType: string;
    bytes: Uint8Array;
}
const storageGuard = (ctx: FeatureContext, size: number) => mutationGuard(ctx.db,
    'SELECT COALESCE(SUM(size_bytes),0)+?<=? FROM files WHERE deleted_at IS NULL',
    [size, contentLimits.attachmentStorageBytesPerDeployment]);

async function checkStorage(ctx: FeatureContext, size: number) {
    const used = await ctx.db.prepare('SELECT COALESCE(SUM(size_bytes),0) AS bytes FROM files WHERE deleted_at IS NULL').first<number>('bytes');
    if ((used ?? 0) + size > contentLimits.attachmentStorageBytesPerDeployment)
        throw new ApiProblem(429, 'STORAGE_LIMIT', 'Attachment storage is full.');
}

function validateUpload(input: Pick<MediaInput, 'name' | 'contentType'>, size: number) {
    if (size > contentLimits.uploadBytesPerFile)
        throw new ApiProblem(413, 'FILE_TOO_LARGE', 'File exceeds the deployment upload limit.');
    if (!contentLimits.uploadTypes.includes(input.contentType))
        throw new ApiProblem(400, 'UNSUPPORTED_FILE_TYPE', 'This file type is not allowed.');
    if (!input.name || input.name.length > 255 || !/^[-\w.+]+\/[-\w.+]+$/.test(input.contentType))
        throw new ApiProblem(400, 'INVALID_FILE', 'Invalid filename or media type.');
}
/** Import caller authorizes destination and includes the new page in the same transaction. */
export async function prepareImportedMedia(ctx: FeatureContext, input: MediaInput | (Omit<MediaInput,'bytes'> & {source:{sizeBytes:number;open:()=>ReadableStream<Uint8Array>}}),stage=true) {
    const size='bytes' in input?input.bytes.byteLength:input.source.sizeBytes;
    validateUpload(input, size);
    await checkStorage(ctx, size);
    const id = createUlid(), storageKey = `pages/${ctx.actor.workspaceId}/${input.pageId}/${id}`;
    const source='bytes' in input?{sizeBytes:size,open:()=>new Blob([input.bytes as Uint8Array<ArrayBuffer>]).stream()}:input.source;
    const storedSize=input.contentType==='image/svg+xml'?(await sanitizedImportBytes(source)).length:size;
    if(stage)await storeImportedSource(ctx.files,storageKey,input.contentType,source,storedSize);
    return { id, storageKey, statements: [storageGuard(ctx, storedSize),ctx.db.prepare('INSERT INTO files (id,workspace_id,page_id,storage_key,original_name,content_type,size_bytes,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(id, ctx.actor.workspaceId, input.pageId, storageKey, input.name, input.contentType, storedSize, ctx.now)], value: { id, pageId: input.pageId, name: input.name, contentType: input.contentType, sizeBytes: storedSize, url: `/api/media/${id}` } };
}
const namedAttachment = `SELECT COALESCE(f.attachment_id,f.id) AS id FROM files f
    JOIN pages p ON p.id=f.page_id AND p.workspace_id=f.workspace_id
    JOIN page_revisions r ON r.id=p.working_revision_id AND r.page_id=p.id
    WHERE f.workspace_id=? AND f.page_id=? AND f.original_name=? AND f.deleted_at IS NULL
    AND f.attachment_version=COALESCE((SELECT v.value FROM json_each(r.attachment_versions_json) v
        WHERE v.key=COALESCE(f.attachment_id,f.id)),1)
    ORDER BY f.created_at,f.id LIMIT 1`;

function versionNote(value?: string) {
    const note = value?.trim() || null;
    if (note && note.length > 500)
        throw new ApiProblem(400, 'INVALID_NOTE', 'Keep the version note within 500 characters.');
    return note;
}

export async function uploadMedia(ctx: FeatureContext, input: MediaInput & { attachmentId?: string; note?: string }) {
    await requirePageLevel(ctx, input.pageId, 'edit');
    validateUpload(input, input.bytes.byteLength);
    const digest = createHash('sha256').update(input.bytes).digest('hex');
    const bytes = input.contentType === 'image/svg+xml'
        ? new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(input.bytes)))
        : input.bytes;
    const sha256 = bytes === input.bytes ? digest : createHash('sha256').update(bytes).digest('hex');
    const note = versionNote(input.note);
    return writeVersion(ctx, {
        pageId: input.pageId, operationKey: input.operationKey, action: 'media.upload',
        request: { pageId: input.pageId, name: input.name, contentType: input.contentType, digest,
            ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}), ...(note ? { note } : {}) },
        prepare: async () => {
            const nameScope = [ctx.actor.workspaceId, input.pageId, input.name];
            const attachmentId = input.attachmentId ?? await ctx.db.prepare(namedAttachment).bind(...nameScope).first<string>('id');
            return {
                attachmentId, name: input.name, contentType: input.contentType, sizeBytes: bytes.byteLength, sha256, note,
                put: (key: string) => ctx.files.put(key, bytes, { sha256, httpMetadata: { contentType: input.contentType } }),
                guard: attachmentId ? undefined : mutationGuard(ctx.db, `SELECT NOT EXISTS(${namedAttachment})`, nameScope),
            };
        },
    });
}

async function mediaPage(ctx: FeatureContext, id: string) {
    const root = await attachmentRoot(ctx, id);
    if (!root?.page_id) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    return root.page_id;
}

export async function restoreMedia(ctx: FeatureContext, id: string, version: number, input: { operationKey: string; note?: string }) {
    const pageId = await mediaPage(ctx, id), note = versionNote(input.note);
    return writeVersion(ctx, {
        pageId, operationKey: input.operationKey, action: 'media.restore', request: { id, version, note },
        prepare: async () => {
            const source = await attachmentFile(ctx.db, ctx.actor.workspaceId, pageId, id, version);
            if (!source) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
            const sha256 = await fileHash(ctx.files, source);
            return {
                attachmentId: id, name: source.original_name, contentType: source.content_type,
                sizeBytes: source.size_bytes, sha256, note,
                put: async (key: string) => {
                    const object = await ctx.files.get(source.storage_key);
                    if (!object) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
                    const options = { sha256, httpMetadata: { contentType: source.content_type } };
                    if (!source.size_bytes) return ctx.files.put(key, new Uint8Array(), options);
                    const stream = new FixedLengthStream(source.size_bytes);
                    await Promise.all([object.body.pipeTo(stream.writable), ctx.files.put(key, stream.readable, options)]);
                },
            };
        },
    });
}

interface VersionWrite {
    pageId: string;
    operationKey: string;
    action: string;
    request: object;
    prepare: () => Promise<{
        attachmentId: string | null; name: string; contentType: string; sizeBytes: number; sha256: string;
        note: string | null; put: (key: string) => Promise<unknown>; guard?: D1PreparedStatement;
    }>;
}

async function writeVersion(ctx: FeatureContext, input: VersionWrite) {
    const { pageId, operationKey, action, request } = input, workspaceId = ctx.actor.workspaceId;
    for (let attempt = 0; ; attempt++) {
        let staged: string | undefined;
        try {
            return await commitOperation(ctx, {
                operationKey, action, request,
                authorize: async () => { await requirePageLevel(ctx, pageId, 'edit'); },
                prepare: async ({ revisionId }) => {
                    const page = await pageRow(ctx, pageId);
                    writable(page);
                    const upload = await input.prepare();
                    const latest = upload.attachmentId ? await attachmentFile(ctx.db, workspaceId, pageId, upload.attachmentId) : null;
                    if (upload.attachmentId && !latest) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
                    await checkStorage(ctx, upload.sizeBytes);

                    const fileId = createUlid(), id = upload.attachmentId ?? fileId;
                    const version = (latest?.attachment_version ?? 0) + 1;
                    const storageKey = `pages/${workspaceId}/${pageId}/${fileId}`;
                    const { name, contentType, sizeBytes, sha256, note } = upload;
                    const statements = [
                        pageGuard(ctx, page, page.revision_id),
                        ...(upload.guard ? [upload.guard] : []),
                        storageGuard(ctx, sizeBytes),
                        ctx.db.prepare(`INSERT INTO files
                            (id,workspace_id,page_id,storage_key,original_name,content_type,size_bytes,created_at,attachment_id,
                             attachment_version,content_sha256,uploaded_by_member_id,version_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
                            .bind(fileId, workspaceId, pageId, storageKey, name, contentType, sizeBytes, ctx.now, upload.attachmentId, version, sha256, ctx.actor.id, note),
                    ];
                    if (latest) {
                        const policy = await contentPolicy(ctx);
                        const live = policy['page.lifecycle.v1'] === 'always-live' && !['draft', 'scheduled'].includes(page.lifecycle);
                        statements.push(workingRevisionUpdate(ctx, pageId, revisionId, live),
                            await revisionStatement(ctx, pageId, revisionId, {
                                ...await snapshot(ctx, page),
                                attachmentVersions: { ...await workingAttachmentVersions(ctx, pageId), [id]: version },
                            }),
                            ...contentEvent(ctx, pageId, revisionId, 'attachment-version', { attachmentId: id, version }));
                    }
                    staged = storageKey;
                    await upload.put(storageKey);
                    return { statements, entity: { id, kind: 'file', revisionId }, detail: { pageId, version },
                        value: { id, pageId, name, contentType, sizeBytes, sha256, version, url: `/api/media/${id}`, downloadUrl: versionUrl(id, version) } };
                },
            });
        } catch (error) {
            if (!(error instanceof ApiProblem) || !['REVISION_CONFLICT', 'ENTITY_CONFLICT'].includes(error.code) || attempt >= 7)
                throw error;
        } finally {
            // A replay can win the receipt race after this request stages a different object.
            if (staged && !await ctx.db.prepare('SELECT 1 FROM files WHERE storage_key=?').bind(staged).first())
                await ctx.files.delete(staged);
        }
    }
}

/** Editors may open any file on a page; view and comment readers only the files the page they can see shows them. */
export async function fileVisibility(ctx: FeatureContext, pageId: string) {
    const access = await requirePageLevel(ctx, pageId, 'view');
    const visible = await readPage(ctx, pageId), limited = access.decision.level === 'view' || access.decision.level === 'comment';
    return { visible, limited, allows: async (id: string) => !limited || visible.properties.coverFileId === id || visible.properties.icon === `file:${id}` || bodyReferencesFile(visible.blocks, id) || await propertyReferencesFile(ctx, pageId, visible.properties, id) };
}

function selectedVersion(revision: RevisionRow, id: string) {
    return (JSON.parse(revision.attachment_versions_json) as AttachmentVersions)[id] ?? 1;
}

async function snapshotExposesVersion(ctx: FeatureContext, pageId: string, revision: RevisionRow, id: string, version: number) {
    const selected = selectedVersion(revision, id);
    const blocks = JSON.parse(revision.body_json) as BlockView[];
    if (blocks.some(block => {
        const source = storedSource(block);
        return source?.id === id && (source.pin ?? selected) === version && version <= selected;
    })) return true;
    if (version !== selected) return false;
    const properties = JSON.parse(revision.properties_json) as PageProperties;
    return properties.coverFileId === id || properties.icon === `file:${id}` || await propertyReferencesFile(ctx, pageId, properties, id);
}

async function publishedVersions(ctx: FeatureContext, pageId: string, id: string, requested?: number) {
    // A version between two published versions may have existed only in a
    // draft. Publication exposes what each snapshot actually references.
    const rows = (await ctx.db.prepare(`SELECT r.* FROM page_revisions r
        JOIN content_published_revisions p ON p.page_id=r.page_id AND p.revision_id=r.id
        WHERE r.page_id=? AND r.deleted_at IS NULL`).bind(pageId).all<RevisionRow>()).results;
    const exposed = new Set<number>();
    for (const revision of rows) {
        const candidates = requested === undefined
            ? new Set([selectedVersion(revision, id), ...(JSON.parse(revision.body_json) as BlockView[])
                .flatMap(block => { const source = storedSource(block); return source?.id === id && source.pin ? [source.pin] : []; })])
            : [requested];
        for (const version of candidates) {
            if (!exposed.has(version) && await snapshotExposesVersion(ctx, pageId, revision, id, version)) exposed.add(version);
        }
        if (requested !== undefined && exposed.has(requested)) break;
    }
    return exposed;
}

export async function mediaHistory(ctx: FeatureContext, id: string) {
    const pageId = await mediaPage(ctx, id), access = await fileVisibility(ctx, pageId);
    if (!await access.allows(id)) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    const visibleId = (access.limited && access.visible.publishedRevisionId) || access.visible.workingRevisionId;
    const currentVersion = selectedVersion(await revisionRow(ctx, pageId, visibleId), id);
    const exposed = access.limited ? await publishedVersions(ctx, pageId, id) : undefined;
    const rows = (await ctx.db.prepare(`SELECT f.*,m.display_name AS uploader FROM files f
        LEFT JOIN members m ON m.id=f.uploaded_by_member_id AND m.workspace_id=f.workspace_id
        WHERE COALESCE(f.attachment_id,f.id)=? AND f.workspace_id=? AND f.page_id=? AND f.deleted_at IS NULL
        ORDER BY f.attachment_version DESC`)
        .bind(id, ctx.actor.workspaceId, pageId).all<MediaRow & { uploader: string | null }>()).results;
    const items = [];
    for (const file of rows) {
        if (exposed && !exposed.has(file.attachment_version)) continue;
        items.push({ version: file.attachment_version, name: file.original_name, contentType: file.content_type,
            sizeBytes: file.size_bytes, sha256: await fileHash(ctx.files, file), createdAt: file.created_at,
            uploaderMemberId: file.uploaded_by_member_id, uploaderDisplayName: file.uploader, note: file.version_note,
            downloadUrl: versionUrl(id, file.attachment_version) });
    }
    return { items, currentVersion };
}

export async function serveMedia(ctx: FeatureContext, id: string, display?: string, version?: number, revision?: string) {
    const pageId = await mediaPage(ctx, id);
    const access = revision ? undefined : await fileVisibility(ctx, pageId);
    if (access && !await access.allows(id)) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');

    const exact = revision ? await visibleRevisionRow(ctx, pageId, revision) : await revisionRow(ctx, pageId,
        (access!.limited && access!.visible.publishedRevisionId) || access!.visible.workingRevisionId);
    const selected = selectedVersion(exact, id), requested = version ?? selected;
    if (revision && (exact.deleted_at || (await pageRow(ctx, pageId)).trashed_at ||
        !await snapshotExposesVersion(ctx, pageId, exact, id, requested)))
        throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    if (access?.limited && !await snapshotExposesVersion(ctx, pageId, exact, id, requested) &&
        !(version !== undefined && (await publishedVersions(ctx, pageId, id, requested)).has(requested)))
        throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');

    const file = await attachmentFile(ctx.db, ctx.actor.workspaceId, pageId, id, requested);
    if (!file) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    return mediaResponse(ctx.files, file, snapshotDisplayAllowed(JSON.parse(exact.properties_json),
        JSON.parse(exact.body_json), id, file.content_type, display));
}
export async function mediaResponse(files: R2Bucket, f: Pick<MediaRow, 'storage_key' | 'original_name' | 'content_type'>, inline: boolean) {
    const object = await files.get(f.storage_key);
    if (!object)
        throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    const headers = { 'Content-Type': f.content_type, 'Content-Disposition': fileDisposition(f.original_name, inline), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store' };
    if (inline && f.content_type === 'image/svg+xml')
        return new Response(sanitizeSvg(await object.text()), { headers });
    return new Response(object.body, { headers });
}
