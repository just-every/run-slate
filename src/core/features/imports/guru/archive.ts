import { parse } from 'yaml';
import { z } from 'zod';
import type { GuruVerificationMetadata } from '../../../shared/api/content';
import { archiveMediaType, readZipArchive, requireArchiveText } from '../archive';
import { archiveMediaSource } from '../archive-stream';
import { parseCsvRows } from '../csv';
import { ImportError } from '../errors';
import { htmlBlocks } from '../html';
import { markdownBlocks } from '../markdown';
import { createImportReport, reportCreated, reportMissingArchiveFile, reportUnmapped, reportWarning } from '../report';
import type { ImportParseOptions, ImportReport, ImportSourceFile, ImportedBlock, ImportedMedia, ImportedPage, NormalizedImport } from '../types';

const collectionPath = 'collection.yaml';
const metadataPath = /^(cards|folders)\/([^/]+)\.ya?ml$/;
const detailsPath = /^[^/]+\.csv$/i;
const cardBodyPath = /^cards\/[^/]+\.(md|html)$/;

export function guruTextEntry(path: string) {
  return path === collectionPath || metadataPath.test(path) || detailsPath.test(path) || cardBodyPath.test(path);
}

const title = z.string().trim().min(1).max(1000);
const items = z.array(z.unknown()).optional();
const cardYaml = z.object({ Title: title, Tags: z.array(z.string().trim().min(1).max(80)).max(100).optional() }).passthrough();
const folderYaml = z.object({ Title: title, Description: z.string().optional(), Items: items }).passthrough();
const collectionYaml = z.object({ Name: title.optional(), Title: title.optional(), Items: items, Version: z.string().optional() }).passthrough();
const folderItem = z.discriminatedUnion('Type', [
  z.object({ Type: z.literal('card'), ID: title }).passthrough(),
  z.object({ Type: z.literal('folder'), ID: title }).passthrough(),
  z.object({ Type: z.literal('section'), Title: title.optional(), Items: items }).passthrough(),
]);

function invalid(message: string): never {
  throw new ImportError('IMPORT_FORMAT_INVALID', message);
}

function yaml<T>(files: Map<string, Uint8Array>, path: string, schema: z.ZodType<T>): T {
  const source = requireArchiveText(files, path);
  let value: unknown;
  try {
    value = parse(source, { schema: 'failsafe', maxAliasCount: 0 });
  } catch {
    invalid(`Invalid Guru YAML in ${path}.`);
  }
  const result = schema.safeParse(value ?? {});
  if (!result.success) invalid(`Invalid Guru metadata in ${path}.`);
  return result.data;
}

interface CardDetails {
  owner?: string;
  verification: GuruVerificationMetadata;
  collection?: string;
  link?: string;
  path: string;
}

function reportFields(report: ImportReport, source: string, fields: string[]) {
  if (fields.length) reportUnmapped(report, `Fields retained only in ${source}`, source, fields.join(', '));
}

function cardDetails(files: Map<string, Uint8Array>, paths: string[], report: ImportReport) {
  const details = new Map<string, CardDetails>();
  const mappedColumns = new Set(['card id', 'owner', 'verifier', 'last verified by', 'last verified', 'verification interval', 'trust state', 'collection name', 'card link']);
  for (const path of paths.filter(path => detailsPath.test(path))) {
    const rows = parseCsvRows([requireArchiveText(files, path)]);
    const first = rows.next();
    const header = first.done ? [] : first.value;
    const columns = new Map(header.map((value, index) => [value.trim().toLowerCase(), index]));
    if (!columns.has('card id')) {
      reportUnmapped(report, 'CSV has no Card ID column', path, 'Slate could not match any rows to cards.');
      continue;
    }
    if (columns.size !== header.length || columns.has('')) invalid(`Guru card details have invalid column names in ${path}.`);
    reportFields(report, path, header.filter(value => !mappedColumns.has(value.trim().toLowerCase())));
    let rowNumber = 1;
    for (const row of rows) {
      rowNumber++;
      if (row.length !== header.length) invalid(`Guru card details have the wrong number of fields in row ${rowNumber} of ${path}.`);
      const field = (column: string) => row[columns.get(column) ?? -1]?.trim() || undefined;
      const id = field('card id');
      if (!id) {
        reportUnmapped(report, `CSV row ${rowNumber} has no Card ID`, path);
        continue;
      }
      if (details.has(id)) invalid(`Guru card details contain duplicate Card ID ${id}.`);
      const verifier = field('verifier');
      const owner = field('owner');
      details.set(id, {
        owner: owner ?? verifier,
        verification: { sourceOwner: owner, verifier, verifiedBy: field('last verified by'), verifiedAt: field('last verified'), interval: field('verification interval'), trustState: field('trust state') },
        collection: field('collection name'),
        link: field('card link'),
        path,
      });
    }
  }
  return details;
}

export function parseGuruArchive(source: ImportSourceFile, options?: ImportParseOptions): NormalizedImport {
  return parseGuruFiles(readZipArchive(source.bytes, options?.limits), source);
}

export function parseGuruFiles(files: Map<string, Uint8Array>, source: Pick<ImportSourceFile, 'name'>): NormalizedImport {
  const paths = [...files.keys()];
  const report = createImportReport();
  const { Name, Title, Items, Version, ...extraCollection } = files.has(collectionPath) ? yaml(files, collectionPath, collectionYaml) : {};
  if (Name && Title && Name !== Title) reportFields(report, collectionPath, ['Title']);
  reportFields(report, collectionPath, [...(Version === undefined ? [] : ['Version']), ...Object.keys(extraCollection)]);
  const details = cardDetails(files, paths, report);
  const containerSourceId = 'guru:collection';
  const pages = new Map<string, ImportedPage>();
  const folderItems = new Map<string, unknown[]>();
  const members = new Map<string, NormalizedImport['members'][number]>();
  const media = new Map<string, ImportedMedia>();
  const cardLinks = new Map<string, string>();
  const collectionNames = new Set<string>();
  const consumed = new Set<string>();

  function resolveResource(path: string) {
    if (!path.startsWith('resources/') || !files.has(path)) return;
    if (!media.has(path)) {
      const data = archiveMediaSource(files, path);
      const bytes = data ? new Uint8Array() : files.get(path)!;
      const name = path.split('/').at(-1)!;
      media.set(path, { sourceId: path, sourceIdentityKind: 'path-derived', name, archivePath: path, bytes, source: data, mediaType: archiveMediaType(path, data?.prefix ?? bytes) });
      reportCreated(report, 'file', name, path);
      consumed.add(path);
    }
    return path;
  }

  for (const path of paths) {
    const match = metadataPath.exec(path);
    if (!match) continue;
    const [, directory, id] = match;
    const sourceId = `${directory}/${id}`;
    consumed.add(path);
    if (pages.has(sourceId)) invalid(`Guru metadata is duplicated for ${sourceId}.`);
    const page: ImportedPage = {
      sourceId, sourceIdentityKind: 'native', containerSourceId, title: '',
      blocks: [], lifecycle: 'live', labels: [], properties: {}, grants: [], revisions: [],
    };
    if (directory === 'folders') {
      const { Title, Description, Items, ...extra } = yaml(files, path, folderYaml);
      reportFields(report, path, Object.keys(extra));
      page.title = Title;
      if (Description) page.blocks = parseMarkdown(Description, sourceId);
      folderItems.set(sourceId, Items ?? []);
    } else {
      const { Title, Tags, ...extra } = yaml(files, path, cardYaml);
      reportFields(report, path, Object.keys(extra));
      page.title = Title;
      page.labels = [...new Set(Tags ?? [])];
      const bodyPaths = [`${sourceId}.md`, `${sourceId}.html`].filter(candidate => files.has(candidate));
      if (bodyPaths.length !== 1) invalid(`Guru card ${sourceId} must have one Markdown or HTML body.`);
      const bodyPath = bodyPaths[0]!;
      consumed.add(bodyPath);
      const body = requireArchiveText(files, bodyPath);
      page.blocks = bodyPath.endsWith('.md') ? parseMarkdown(body, sourceId) : htmlBlocks(body, sourceId, report, href => resolveResource(guruPath(href) ?? ''));
      const imported = details.get(id!);
      if (!imported) reportWarning(report, page.title, sourceId, 'No Card Manager CSV row matched this card. Ownership and source verification details are unavailable.');
      if (imported?.link) {
        if (cardLinks.has(imported.link)) invalid(`Guru card details assign the same Card Link to multiple cards in ${imported.path}.`);
        cardLinks.set(imported.link, sourceId);
      }
      if (imported?.collection) collectionNames.add(imported.collection);
      const owner = imported?.owner;
      if (imported && !owner) reportWarning(report, page.title, sourceId, 'The Card Manager CSV contains no owner or assigned verifier.');
      page.guruCard = { verification: imported?.verification ?? {}, ...(owner ? { ownerSourceId: owner } : {}) };
      if (owner && !members.has(owner)) members.set(owner, { sourceId: owner, sourceIdentityKind: 'path-derived', displayName: owner, status: 'inactive-historical' });
    }
    pages.set(sourceId, page);
    reportCreated(report, 'page', page.title, sourceId);
  }
  if (!files.has(collectionPath) && !pages.size) invalid('Choose a Guru Collection ZIP containing collection.yaml or card and folder metadata.');
  for (const [id, row] of details) {
    if (!pages.has(`cards/${id}`)) reportUnmapped(report, `CSV Card ID ${id} has no card in this collection`, row.path);
  }

  const placed = new Set<string>();
  function placeItems(items: unknown[], parent?: string) {
    const source = parent ?? collectionPath;
    const pending = [...items].reverse();
    let position = 0;
    while (pending.length) {
      const result = folderItem.safeParse(pending.pop());
      if (!result.success) invalid(`Invalid Guru hierarchy item in ${source}.`);
      const item = result.data;
      if (item.Type === 'section') {
        const { Type, Title, Items, ...extra } = item;
        reportFields(report, source, Object.keys(extra));
        reportUnmapped(report, Title ?? 'Guru section', source, 'The section heading was omitted. Its items were kept in order.');
        const entries = Items ?? [];
        for (let index = entries.length - 1; index >= 0; index--) pending.push(entries[index]);
        continue;
      }
      const { Type, ID, ...extra } = item;
      const target = `${Type}s/${ID}`;
      reportFields(report, target, Object.keys(extra));
      const page = pages.get(target);
      if (!page) reportUnmapped(report, target, source, 'The referenced card or folder is missing from the archive.');
      else if (!placed.has(target)) {
        placed.add(target);
        page.parentSourceId = parent;
        page.sourcePosition = position++;
      } else {
        reportUnmapped(report, page.title, source, 'Slate kept one placement for this card or folder.');
      }
    }
  }
  for (const [parent, children] of folderItems) placeItems(children, parent);
  if (Items) placeItems(Items);

  function resolveLinks(blocks: ImportedBlock[]) {
    for (const block of blocks) {
      for (const link of block.links) {
        const path = guruPath(link.href);
        const resourceId = path && resolveResource(path);
        if (resourceId) {
          link.kind = 'attachment';
          link.targetSourceId = resourceId;
        } else {
          const target = (path && pages.has(path) ? path : undefined) ?? cardLinks.get(link.href);
          if (target) {
            link.kind = 'page';
            link.targetSourceId = target;
          } else if (path?.startsWith('resources/') || /^https:\/\/content\.api\.getguru\.com\//i.test(link.href)) {
            reportMissingArchiveFile(report, link.href, block.sourceId);
          }
        }
      }
      resolveLinks(block.children);
    }
  }
  for (const page of pages.values()) resolveLinks(page.blocks);

  for (const path of paths) {
    if (path !== collectionPath && !detailsPath.test(path) && !consumed.has(path)) {
      reportUnmapped(report, path, path, 'No card or folder used this archive entry.');
    }
  }
  const manifestName = Name ?? Title;
  if (collectionNames.size > 1) reportUnmapped(report, 'Conflicting CSV collection names', collectionPath, 'A Guru Collection ZIP is imported into a single Slate container.');
  else if (manifestName && collectionNames.size === 1 && !collectionNames.has(manifestName)) {
    reportUnmapped(report, 'CSV Collection Name', collectionPath, 'Slate used the name from collection.yaml.');
  }
  if (cardLinks.size) reportUnmapped(report, 'Card Link', 'Guru Card Manager CSV', 'Used to resolve links between imported cards. Original URLs remain in the supplied CSV.');
  const collectionName = manifestName ?? (collectionNames.size === 1 ? [...collectionNames][0]! : source.name.replace(/\.zip$/i, '') || 'Guru collection');
  reportCreated(report, 'container', collectionName, containerSourceId);
  return {
    format: 'guru-collection', sourceName: source.name,
    containers: [{ sourceId: containerSourceId, sourceIdentityKind: 'path-derived', name: collectionName, personal: false, labels: [], grants: [] }],
    members: [...members.values()], pages: [...pages.values()], databases: [], records: [], media: [...media.values()], report,
  };

  function parseMarkdown(body: string, sourceId: string) {
    return markdownBlocks(body, sourceId, { report, resolveMedia: href => resolveResource(guruPath(href) ?? '') });
  }
}

function guruPath(href: string) {
  const match = /^(?:\.\/|\.\.\/|\/)?((?:cards|folders|resources)\/[^?#]+)(?:[?#]|$)/.exec(href);
  if (!match) return;
  try {
    const path = decodeURIComponent(match[1]!);
    if (!path.split('/').some(segment => segment === '..' || segment === '.')) {
      return path.startsWith('resources/') ? path : path.replace(/\.(?:ya?ml|md|html)$/i, '');
    }
  } catch {
    return;
  }
}
