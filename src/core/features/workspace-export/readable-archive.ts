import {materializeSynced} from '../editor/synced/read';
import type {ReadableExportInput} from './readable';
import {exportComments} from './comments';
import { pageDisplay } from './display';
import {openRecord} from '../databases/records';
import {renderPdf} from './pdf';
import {zipSync,strToU8} from 'fflate';
import type {FeatureContext} from '../../app/feature-context';
import {ApiProblem} from '../../app/problems';
import {serveMedia} from '../media/service';
import {revisionRow} from '../pages/repository';
import type {AttachmentVersions, MediaRow} from '../media/versions';
import type {BlockView} from '../../shared/api/content';
import {readPage} from '../pages/service';
import {markdownDocument} from './markdown';
import {htmlDocument} from './html';
import {pdfContent} from './pdf-content';
import {createUlid} from '../../shared/ulid';
/** STAT-004: the manifest says exactly what the attestation is now; the body carries no
 * verification text, so a re-imported copy can never read as verified. */
function exportedVerification(v:unknown){const x=v as {state:string|null;ownerDisplayName:string;verifiedAt:string;expiresAt:string|null;revisionId:string}|undefined;return x?.state?{verification:{state:x.state,verifiedBy:x.ownerDisplayName,verifiedAt:x.verifiedAt,expiresAt:x.expiresAt,revisionId:x.revisionId}}:{};}
async function readableFiles(ctx: FeatureContext, doc: Awaited<ReturnType<typeof readPage>>, entries: Record<string, Uint8Array>, report: string[]) {
  const pageId = doc.page.id;
  const revisionId = ['view', 'comment'].includes(doc.permissions.level)
    ? doc.publishedRevisionId ?? doc.workingRevisionId : doc.workingRevisionId;
  const selected = (await revisionRow(ctx, pageId, revisionId)).attachment_versions_json;
  const versions = JSON.parse(selected) as AttachmentVersions;
  const pins = doc.blocks.flatMap(({ attachment }) => attachment && attachment.version !== attachment.currentVersion
    ? [{ id: attachment.id, version: attachment.version }] : []);
  const rows = (await ctx.db.prepare(`SELECT f.*,COALESCE(f.attachment_id,f.id) AS root_id
      FROM files f LEFT JOIN json_each(?) selection ON selection.key=COALESCE(f.attachment_id,f.id)
      WHERE f.workspace_id=? AND f.page_id=? AND f.deleted_at IS NULL
      AND (f.attachment_version=COALESCE(selection.value,1) OR EXISTS (
        SELECT 1 FROM json_each(?) pin WHERE json_extract(pin.value,'$.id')=COALESCE(f.attachment_id,f.id)
        AND json_extract(pin.value,'$.version')=f.attachment_version))`)
    .bind(selected, ctx.actor.workspaceId, pageId, JSON.stringify(pins)).all<MediaRow & { root_id: string }>()).results;
  const files = new Map<string, { id: string; pageId: string; entry: string; name: string; mediaType: string }>();
  for (const file of rows) {
    const { root_id: root, attachment_version: version } = file;
    // Pin the byte read as well as the manifest so a concurrent replacement
    // cannot attach the wrong file type or bytes to this export.
    let response: Response;
    try { response = await serveMedia(ctx, root, undefined, version); }
    catch (error) {
      if (error instanceof ApiProblem && error.status === 404) continue;
      throw error;
    }
    const id = version === (versions[root] ?? 1) ? root : `${root}~${version}`;
    const entry = `media/${id}`;
    entries[entry] = new Uint8Array(await response.arrayBuffer());
    files.set(`${root}:${version}`, { id, pageId, entry, name: file.original_name, mediaType: file.content_type });
  }
  if (files.size && Object.keys(versions).length)
    report.push(`${doc.page.title}: The readable archive carries selected attachment files. Retain a workspace backup for the full attachment history.`);
  const blocks = doc.blocks.map(({ attachment, ...block }): BlockView => {
    if (!attachment) return block;
    const file = files.get(`${attachment.id}:${attachment.version}`);
    if (!file) {
      report.push(`${doc.page.title}: ${attachment.name} version ${attachment.version} could not be included.`);
      return { ...block, content: { ...block.content as object, source: null } };
    }
    const content = block.content as { kind: string; caption: string; alt: string };
    return { ...block, content: { ...content, source: {
      fileId: file.id, url: `/api/media/${file.id}`, name: file.name, contentType: file.mediaType,
      sizeLabel: `${Math.ceil(attachment.sizeBytes / 1024)} KB`,
    } } };
  });
  return { blocks, media: files.values() };
}
export async function readableArchive(ctx: FeatureContext, input: ReadableExportInput, allowed: ReadonlySet<string>) {
  const entries: Record<string, Uint8Array> = {};
  const pages: unknown[] = [], media: unknown[] = [], databases: unknown[] = [], records: unknown[] = [];
  const report: string[] = [];
  for (const id of allowed) {
    const doc = await readPage(ctx, id);
    doc.blocks = materializeSynced(doc.blocks, doc.page.title);
    const attachments = await readableFiles(ctx, doc, entries, report);
    const blocks = attachments.blocks;
    media.push(...attachments.media);
    const comments = input.includeComments === false
      ? undefined : await exportComments(ctx, id, blocks, ['edit', 'full'].includes(doc.permissions.level));
    if (comments) entries[`pages/${id}.comments.json`] = strToU8(JSON.stringify(comments));
    const display = pageDisplay(doc.properties), title = doc.page.title;
    if (input.format === 'pdf') {
      entries[`pages/${id}.pdf`] = await renderPdf(title, pdfContent(blocks));
      entries[`pages/${id}.html`] = strToU8(htmlDocument(title, blocks, display, comments));
    } else if (input.format === 'html') {
      entries[`pages/${id}.html`] = strToU8(htmlDocument(title, blocks, display, comments));
    } else {
      entries[`pages/${id}.md`] = strToU8(markdownDocument(title, blocks));
    }
    pages.push({
      id, parentId: doc.parentPageId && allowed.has(doc.parentPageId) ? doc.parentPageId : null,
      title, labels: doc.properties.labels ?? [], display, blocks, comments, ...exportedVerification(doc.verification),
    });
    const database = await ctx.db.prepare('SELECT id FROM databases WHERE page_id=?').bind(id).first<{ id: string }>();
    if (database) {
      const fields = (await ctx.db.prepare('SELECT id,name,field_type,config_json FROM database_fields WHERE database_id=? ORDER BY position')
        .bind(database.id).all<{ id: string; name: string; field_type: string; config_json: string }>()).results;
      databases.push({ id: database.id, pageId: id, title, fields: fields.map(field => ({
        id: field.id, name: field.name, type: field.field_type, config: JSON.parse(field.config_json),
      })) });
    }
    const record = await ctx.db.prepare('SELECT database_id FROM database_records WHERE page_id=?').bind(id).first<{ database_id: string }>();
    if (record) {
      const values = (await openRecord(ctx, id)).values;
      records.push({ id, pageId: id, databaseId: record.database_id, values });
      const quote = (value: unknown) => `"${String(typeof value === 'object' ? JSON.stringify(value) : value ?? '').replaceAll('"', '""')}"`;
      entries[`records/${id}.csv`] = strToU8(Object.keys(values).map(quote).join(',') + '\n' + Object.values(values).map(quote).join(',') + '\n');
    }
  }
  entries['slate-readable.json'] = strToU8(JSON.stringify({ version: 1, pages, media, databases, records, report }));
  return { contentType: 'application/zip', bytes: zipSync(entries, { level: 1 }), filename: `slate-${input.scope}-${createUlid()}.zip`, report };
}
