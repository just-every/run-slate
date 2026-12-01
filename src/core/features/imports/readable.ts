import {commentArchiveSchema} from '../workspace-export/comment-archive';
import {validateReadableComments} from './readable-comments';
import {readZipArchive} from './archive';
import {z} from 'zod';
import {ApiProblem} from '../../app/problems';
import {readableBlock} from './readable-blocks';
import type {NormalizedImport,ImportSourceFile,ImportParseOptions,ImportReportEntry} from './types';
const blockSchema=z.object({id:z.string(),blockType:z.string(),content:z.unknown(),parentBlockId:z.string().nullable(),treePosition:z.string()});
const manifestSchema=z.object({
 version:z.literal(1),
 pages:z.array(z.object({id:z.string(),parentId:z.string().nullable(),title:z.string(),labels:z.array(z.string()),display:z.object({typeface:z.enum(['default','serif','mono']),smallText:z.boolean(),fullWidth:z.boolean()}).strict().optional(),blocks:z.array(blockSchema),comments:commentArchiveSchema.optional(),verification:z.unknown().optional()})),
 media:z.array(z.object({id:z.string(),pageId:z.string(),entry:z.string(),name:z.string(),mediaType:z.string()})),
 databases:z.array(z.object({id:z.string(),pageId:z.string(),title:z.string(),fields:z.array(z.object({id:z.string(),name:z.string(),type:z.string(),config:z.record(z.string(),z.unknown())}))})).optional(),
 records:z.array(z.object({id:z.string(),pageId:z.string(),databaseId:z.string(),values:z.record(z.string(),z.union([z.string(),z.array(z.string()),z.number(),z.boolean(),z.null()]))})).optional(),
 report:z.array(z.string()),
});
const sourceIdentities = new Set(['person', 'file', 'relation']);
const sourceSnapshots = new Set(['formula', 'rollup', 'created-at', 'updated-at', 'identifier']);

export function parseReadable(source: ImportSourceFile, options?: ImportParseOptions): NormalizedImport {
  const entries = readZipArchive(source.bytes, options?.limits);
  const manifest = entries.get('slate-readable.json');
  if (!manifest) throw new ApiProblem(400, 'INVALID_READABLE_ARCHIVE', 'This archive has no Slate readable manifest.');
  const parsed = manifestSchema.parse(JSON.parse(new TextDecoder().decode(manifest)));
  const pageTitles = new Map(parsed.pages.map(page => [page.id, page.title]));
  const pageIds = new Set(pageTitles.keys());
  const databases = new Map(parsed.databases?.map(database => [database.id, {
    ...database, fieldsById: new Map(database.fields.map(field => [field.id, field])),
  }]));
  const unmapped: ImportReportEntry[] = [];
  const warnings: ImportReportEntry[] = parsed.report.map(detail => ({kind:'construct', label:'Source export report', detail}));
  const records: NormalizedImport['records'] = [];
  for (const record of parsed.records ?? []) {
    const database = databases.get(record.databaseId);
    if (!pageIds.has(record.pageId) || !database) {
      const missing = pageIds.has(record.pageId) ? 'database definition' : 'record page';
      unmapped.push({
        kind: 'record', sourceId: record.id, label: pageTitles.get(record.pageId) ?? record.id,
        detail: `The archive lacks the ${missing}. Record values remain in the original archive (field IDs: ${Object.keys(record.values).join(', ') || 'none'}).`,
      });
      continue;
    }
    const fields = Object.entries(record.values).filter(([id, value]) => {
      const field = database.fieldsById.get(id);
      if (!field || value == null || Array.isArray(value) && value.length === 0) return true;
      const identity = sourceIdentities.has(field.type);
      if (!identity && !sourceSnapshots.has(field.type)) return true;
      unmapped.push({
        kind: 'record', sourceId: record.id, label: field.name,
        detail: identity
          ? 'Source references remain in the original archive. Select the corresponding items in the destination.'
          : 'The value is a source snapshot and remains in the original archive. The destination uses its own metadata or a configured calculation.',
      });
      return false;
    });
    records.push({
      sourceId: record.id, sourceIdentityKind: 'native', databaseSourceId: record.databaseId,
      pageSourceId: record.pageId, fields: Object.fromEntries(fields), blocks: [], labels: [],
    });
  }
  return {
    format: 'slate-readable', sourceName: source.name,
    containers: [{sourceId:'readable-container', sourceIdentityKind:'path-derived', name:source.name, personal:false, labels:[], grants:[]}],
    members: [...new Map(parsed.pages.flatMap(page => page.comments?.authors ?? []).map(author => [
      author.id, {sourceId:author.id, sourceIdentityKind:'native' as const, displayName:author.displayName, status:'inactive-historical' as const},
    ])).values()],
    pages: parsed.pages.map(page => {
      if (page.comments) validateReadableComments(page.comments, page.blocks);
      if (page.verification != null) warnings.push({
        kind: 'page', sourceId: page.id, label: page.title,
        detail: 'Source verification remains in the original archive. The imported copy has no verification.',
      });
      return {
        sourceId: page.id, sourceIdentityKind: 'native', parentSourceId: page.parentId ?? undefined,
        containerSourceId: 'readable-container', title: page.title, comments: page.comments,
        labels: page.labels, display: page.display, lifecycle: 'live', grants: [], revisions: [], properties: {},
        blocks: page.blocks.map(block => readableBlock(block as Parameters<typeof readableBlock>[0], pageIds, warnings)),
      };
    }),
    media: parsed.media.map(file => {
      const bytes = entries.get(file.entry);
      if (!bytes) throw new ApiProblem(400, 'MISSING_ATTACHMENT', 'A readable archive attachment is missing.');
      return {
        sourceId: file.id, sourceIdentityKind: 'native', ownerPageSourceId: file.pageId,
        name: file.name, mediaType: file.mediaType, bytes,
      };
    }),
    databases: (parsed.databases ?? []).map(database => ({
      sourceId: database.id, sourceIdentityKind: 'native', pageSourceId: database.pageId,
      containerSourceId: 'readable-container', title: database.title,
      fields: database.fields.map(field => ({
        sourceId: field.id, sourceIdentityKind: 'native', name: field.name, type: field.type,
        options: Array.isArray(field.config.options) ? field.config.options as string[] : undefined,
        rawConfiguration: field.config,
      })),
    })),
    records,
    report: {created: [], unmapped, warnings},
  };
}
