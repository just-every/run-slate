import { parse } from 'yaml';
import { z } from 'zod';
import type { GuruVerificationMetadata } from '../../../shared/api/content';
import { archiveMediaType, readZipArchive, requireArchiveText } from '../archive';
import { archiveMediaSource } from '../archive-stream';
import { parseCsvRows } from '../csv';
import { ImportError } from '../errors';
import { htmlBlocks } from '../html';
import { markdownBlocks } from '../markdown';
import { createImportReport, reportCreated, reportUnmapped, reportWarning } from '../report';
import type { ImportParseOptions, ImportSourceFile, ImportedBlock, ImportedMedia, ImportedPage, NormalizedImport } from '../types';

const collectionPath = 'collection.yaml';
const metadataPath = /^(cards|folders)\/([^/]+)\.ya?ml$/;
const detailsPath = /^[^/]+\.csv$/i;
const cardBodyPath = /^cards\/[^/]+\.(md|html)$/;

export function guruTextEntry(path: string) {
  return path === collectionPath || metadataPath.test(path) || detailsPath.test(path) || cardBodyPath.test(path);
}

const title = z.string().trim().min(1).max(1000);
const cardYaml = z.object({ Title: title, Tags: z.array(z.string().trim().min(1).max(80)).max(100).optional() });
const folderYaml = z.object({ Title: title, Description: z.string().optional(), Items: z.array(z.unknown()).optional() });
const collectionYaml = z.object({ Name: title.optional(), Title: title.optional() });
const folderItem = z.discriminatedUnion('Type', [
  z.object({ Type: z.literal('card'), ID: title }),
  z.object({ Type: z.literal('folder'), ID: title }),
  z.object({ Type: z.literal('section'), Items: z.array(z.unknown()).optional() }),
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
}

function cardDetails(files: Map<string, Uint8Array>, paths: string[]) {
  const details = new Map<string, CardDetails>();
  for (const path of paths.filter(path => detailsPath.test(path))) {
    const rows = parseCsvRows([requireArchiveText(files, path)]);
    const first = rows.next();
    if (first.done) continue;
    const header = first.value;
    const columns = new Map(header.map((value, index) => [value.trim().toLowerCase(), index]));
    if (!columns.has('card id')) continue;
    for (const row of rows) {
      const field = (column: string) => row[columns.get(column) ?? -1]?.trim() || undefined;
      const id = field('card id');
      if (!id) continue;
      if (details.has(id)) invalid(`Guru card details contain duplicate Card ID ${id}.`);
      const verifier = field('verifier');
      const verifiedBy = field('last verified by');
      const verifiedAt = field('last verified');
      const interval = field('verification interval');
      details.set(id, {
        owner: field('owner') ?? verifier,
        verification: { verifier, verifiedBy, verifiedAt, interval },
        collection: field('collection name'),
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
  const collection = files.has(collectionPath) ? yaml(files, collectionPath, collectionYaml) : {};
  const details = cardDetails(files, paths);
  const report = createImportReport();
  const containerSourceId = 'guru:collection';
  const pages = new Map<string, ImportedPage>();
  const folderItems = new Map<string, unknown[]>();
  const members = new Map<string, NormalizedImport['members'][number]>();
  const media = new Map<string, ImportedMedia>();
  const collectionNames = new Set<string>();
  let cardCount = 0;
  let matchedDetails = 0;

  function resolveResource(href: string) {
    const path = href.replace(/^\.\//, '');
    if (!path.startsWith('resources/') || !files.has(path)) return;
    if (!media.has(path)) {
      const data = archiveMediaSource(files, path);
      const bytes = data ? new Uint8Array() : files.get(path)!;
      const name = path.split('/').at(-1)!;
      media.set(path, { sourceId: path, sourceIdentityKind: 'path-derived', name, archivePath: path, bytes, source: data, mediaType: archiveMediaType(path, data?.prefix ?? bytes) });
      reportCreated(report, 'file', name, path);
    }
    return path;
  }

  for (const path of paths) {
    const match = metadataPath.exec(path);
    if (!match) continue;
    const [, directory, id] = match;
    const sourceId = `${directory}/${id}`;
    if (pages.has(sourceId)) invalid(`Guru metadata is duplicated for ${sourceId}.`);
    const page: ImportedPage = {
      sourceId, sourceIdentityKind: 'native', containerSourceId, title: '',
      blocks: [], lifecycle: 'live', labels: [], properties: {}, grants: [], revisions: [],
    };
    if (directory === 'folders') {
      const folder = yaml(files, path, folderYaml);
      page.title = folder.Title;
      if (folder.Description) page.blocks = markdownBlocks(folder.Description, sourceId);
      folderItems.set(sourceId, folder.Items ?? []);
    } else {
      cardCount++;
      const card = yaml(files, path, cardYaml);
      page.title = card.Title;
      page.labels = [...new Set(card.Tags ?? [])];
      const bodyPaths = [`${sourceId}.md`, `${sourceId}.html`].filter(candidate => files.has(candidate));
      if (bodyPaths.length !== 1) invalid(`Guru card ${sourceId} must have one Markdown or HTML body.`);
      const bodyPath = bodyPaths[0]!;
      const body = requireArchiveText(files, bodyPath);
      page.blocks = bodyPath.endsWith('.md') ? markdownBlocks(body, sourceId) : htmlBlocks(body, sourceId, report, resolveResource);
      const imported = details.get(id!);
      if (imported) matchedDetails++;
      if (imported?.collection) collectionNames.add(imported.collection);
      const owner = imported?.owner;
      page.guruCard = { verification: imported?.verification ?? {}, ...(owner ? { ownerSourceId: owner } : {}) };
      if (owner && !members.has(owner)) members.set(owner, { sourceId: owner, sourceIdentityKind: 'path-derived', displayName: owner, status: 'inactive-historical' });
    }
    pages.set(sourceId, page);
    reportCreated(report, 'page', page.title, sourceId);
  }
  if (!files.has(collectionPath) && !pages.size) invalid('Choose a Guru Collection ZIP containing collection.yaml or card and folder metadata.');
  if (cardCount && !matchedDetails) reportWarning(report, 'Guru card details', undefined, 'No Card Manager CSV rows matched these cards. Ownership and source verification details are unavailable.');
  else if (matchedDetails < cardCount) reportWarning(report, 'Guru card details', undefined, 'Some cards have no matching Card Manager CSV row.');

  for (const [parent, items] of folderItems) {
    const pending = [...items].reverse();
    let position = 0;
    while (pending.length) {
      const result = folderItem.safeParse(pending.pop());
      if (!result.success) invalid(`Invalid Guru folder item in ${parent}.`);
      const item = result.data;
      if (item.Type === 'section') {
        const entries = item.Items ?? [];
        for (let index = entries.length - 1; index >= 0; index--) pending.push(entries[index]);
        continue;
      }
      const target = `${item.Type}s/${item.ID}`;
      const page = pages.get(target);
      if (!page) reportUnmapped(report, target, parent, 'The referenced card or folder is missing from the archive.');
      else if (!page.parentSourceId) {
        page.parentSourceId = parent;
        page.sourcePosition = position++;
      } else if (page.parentSourceId !== parent) {
        reportWarning(report, page.title, target, 'This item appears in more than one Guru folder. Slate kept its first placement.');
      }
    }
  }

  function resolveLinks(blocks: ImportedBlock[]) {
    for (const block of blocks) {
      for (const link of block.links) {
        const path = link.href.replace(/^\.\//, '');
        const resourceId = resolveResource(link.href);
        if (resourceId) {
          link.kind = 'attachment';
          link.targetSourceId = resourceId;
        } else if (pages.has(path)) {
          link.kind = 'page';
          link.targetSourceId = path;
        }
      }
      resolveLinks(block.children);
    }
  }
  for (const page of pages.values()) resolveLinks(page.blocks);

  const collectionName = collection.Name ?? collection.Title ?? (collectionNames.size === 1 ? [...collectionNames][0]! : source.name.replace(/\.zip$/i, '') || 'Guru collection');
  reportCreated(report, 'container', collectionName, containerSourceId);
  return {
    format: 'guru-collection', sourceName: source.name,
    containers: [{ sourceId: containerSourceId, sourceIdentityKind: 'path-derived', name: collectionName, personal: false, labels: [], grants: [] }],
    members: [...members.values()], pages: [...pages.values()], databases: [], records: [], media: [...media.values()], report,
  };
}
