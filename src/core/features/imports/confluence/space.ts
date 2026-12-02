import {archiveMediaSource} from '../archive-stream';
import {compactBlockStore} from '../compact-block-store';
import { archiveMediaType } from "../archive";
import { createImportReport, reportCreated, reportMissingArchiveFile, reportUnmapped, reportWarning } from "../report";
import { ImportError } from "../errors";
import { importSafetyLimits } from "../safety";
import type { ImportBlockKind, ImportParseOptions, ImportSourceFile, ImportedBlock, ImportedContainer, ImportedGrant, ImportedMedia, ImportedPage, ImportedRevision, NormalizedImport } from "../types";
import { confluenceGrants, confluenceMembers, memberSourceId, reviewCloudAccess } from "./grants";

/** Cloud tables use UTC when the exported timestamp has no offset. */
function confluenceInstant(value: string | undefined) {
  if (!value?.trim()) return undefined;
  const text = value.trim().replace(" ", "T");
  const instant = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}
import { parseStorageFormat } from "./storage";
import { readConfluenceExport, requireTable, tableRows } from "./tables";

/**
 * Confluence Cloud's space export. `content.csv` is the tree and the version
 * ledger, `bodycontent.csv` holds storage-format bodies, and the remaining
 * tables carry labels, restrictions, properties and the plugin data the product
 * keeps beside a space. Everything Slate has no home for is named in the report
 * rather than dropped silently.
 */

const storageBodyType = "2";
const importedAsPage = new Set(["PAGE", "BLOGPOST"]);
const importedAsEmptyPage = new Set(["FOLDER"]);
const namedNotImported = new Set(["WHITEBOARD", "DATABASE", "SLIDE", "EMBED", "COMMENT", "ATTACHMENT", "CUSTOM", "SPACEDESCRIPTION"]);

interface ContentRow extends Record<string, string> {
  contentid: string;
  contenttype: string;
  title: string;
  version: string;
  prevver: string;
  content_status: string;
  spaceid: string;
  parentid: string;
  child_position: string;
  versioncomment: string;
  lastmoddate: string;
}

function emojiFrom(hex: string): string | undefined {
  const codePoint = Number.parseInt(hex.replace(/^"|"$/g, ""), 16);
  return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
}

/** Roots first, then each parent's children in `child_position` order. */
function inTreeOrder(rows: ContentRow[]): ContentRow[] {
  const byParent = new Map<string, ContentRow[]>();
  const ids = new Set(rows.map((row) => row.contentid));
  for (const row of rows) {
    const parent = ids.has(row.parentid) ? row.parentid : "";
    const siblings = byParent.get(parent) ?? [];
    siblings.push(row);
    byParent.set(parent, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => (Number(left.child_position) || 0) - (Number(right.child_position) || 0) || left.contentid.localeCompare(right.contentid));
  }
  const ordered: ContentRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string) => {
    for (const row of byParent.get(parent) ?? []) {
      if (seen.has(row.contentid)) continue;
      seen.add(row.contentid);
      ordered.push(row);
      walk(row.contentid);
    }
  };
  walk("");
  for (const row of rows) if (!seen.has(row.contentid)) ordered.push(row);
  return ordered;
}

function walkBlocks(blocks: ImportedBlock[], visit: (block: ImportedBlock) => void) {
  for (const block of blocks) {
    visit(block);
    walkBlocks(block.children, visit);
  }
}

export function parseConfluenceCsvSpace(files: Map<string, Uint8Array>, source: Pick<ImportSourceFile,'name'>, options?: ImportParseOptions): NormalizedImport {
  const { tables, descriptor } = readConfluenceExport(files, importSafetyLimits(options));
  const report = createImportReport();
  const noted = new Set<string>();
  const note = (label: string, sourceId?: string, detail?: string) => {
    const key = `${label}|${sourceId ?? ""}|${detail ?? ""}`;
    if (noted.has(key)) return;
    noted.add(key);
    reportUnmapped(report, label, sourceId, detail);
  };

  const containers: ImportedContainer[] = requireTable(tables, "spaces").rows.map((space) => {
    const sourceId = `confluence-space:${space.spaceid}`;
    reportCreated(report, "container", space.spacename || space.spacekey || sourceId, sourceId);
    return {
      sourceId,
      sourceIdentityKind: "native" as const,
      name: space.spacename || space.spacekey || `Confluence space ${space.spaceid}`,
      key: space.spacekey,
      // `CONT-005`/`SHARE-004`: nothing in a personal space carries a general grant.
      personal: (space.spacetype ?? "").toLowerCase() === "personal",
      labels: [] as string[],
      grants: [] as ImportedGrant[],
    };
  });
  const containerIds = new Set(containers.map((container) => container.sourceId));
  if (!containers.length || containerIds.size !== containers.length || containerIds.has("confluence-space:")) {
    throw new ImportError("IMPORT_FORMAT_INVALID", "The space export needs distinct nonempty space IDs.");
  }
  const defaultContainer = containers[0]!.sourceId;
  const personalContainers = new Set(containers.filter((container) => container.personal).map((container) => container.sourceId));
  if (personalContainers.size) {
    reportWarning(report, "The exported space is a personal space, so no imported page carries a general access grant", defaultContainer);
  }

  const content = requireTable(tables, "content").rows as ContentRow[];
  const contentById = new Map<string, ContentRow>();
  for (const row of content) {
    if (!row.contentid || contentById.has(row.contentid)) {
      throw new ImportError("IMPORT_FORMAT_INVALID", `Confluence content.csv contains a blank or repeated content ID: ${row.contentid || "(blank)"}.`);
    }
    contentById.set(row.contentid, row);
  }
  const containerOf = (row: ContentRow | undefined): string => {
    if (!row) return defaultContainer;
    const declared = row.spaceid ? `confluence-space:${row.spaceid}` : "";
    if (declared && containerIds.has(declared)) return declared;
    note("Confluence content names no space this export carries", `confluence-content:${row.contentid}`, row.spaceid || "(blank spaceid)");
    return defaultContainer;
  };

  // `bodycontent` has one row per body type. Only storage format (2) is a page
  // body; a plugin payload row must never blank the page it shares an id with.
  const bodiesByContent = new Map<string, Map<string, Record<string,string>>>();
  for (const row of tableRows(tables, "bodycontent")) {
    const id = row.contentid ?? "";
    if (!bodiesByContent.has(id)) bodiesByContent.set(id, new Map());
    // Keep the lazy row rather than copying every decompressed body into a
    // second map. Only the requested page/revision body is expanded below.
    const byType = bodiesByContent.get(id)!;
    const type = row.bodytypeid ?? "";
    if (byType.has(type)) {
      throw new ImportError("IMPORT_FORMAT_INVALID", `Confluence bodycontent.csv repeats body type ${type} for content ${id}.`);
    }
    byType.set(type, row);
  }
  const storageBodiesRead = new Set<string>();
  const storageBodyFor = (contentid: string): string | undefined => {
    const row = bodiesByContent.get(contentid)?.get(storageBodyType);
    if (row) storageBodiesRead.add(contentid);
    return row?.body;
  };

  const current = content.filter((row) => !row.prevver && ["current", "archived"].includes(row.content_status));
  const historicalByOwner = new Map<string, ContentRow[]>();
  for (const row of content) {
    if (!row.prevver || !["current", "historical", "archived"].includes(row.content_status)) continue;
    const versions = historicalByOwner.get(row.prevver) ?? [];
    versions.push(row);
    historicalByOwner.set(row.prevver, versions);
  }
  const drafts = content.filter((row) => row.content_status === "draft");
  for (const row of content) {
    if (["current", "draft", "historical", "archived"].includes(row.content_status)) continue;
    note(`Confluence content status "${row.content_status}" was not imported`, `confluence-content:${row.contentid}`, row.title || undefined);
  }

  // Account for every property row, without expanding thousands of identical
  // unsupported property names into equally many review items.
  const icons = new Map<string, string>();
  const propertyLosses=new Map<string,{unsupported:number;malformed:number;unmapped:number}>();
  const iconTargets=new Set(current.filter(row=>importedAsPage.has(row.contenttype)||importedAsEmptyPage.has(row.contenttype)).map(row=>row.contentid));
  for (const property of tableRows(tables, "contentproperties")) {
    const name=property.propertyname||'(unnamed)';
    const counts=propertyLosses.get(name)??{unsupported:0,malformed:0,unmapped:0};
    if(name!=="titleEmoji")counts.unsupported++;
    else {
      const value=(property.stringval??'').replace(/^"|"$/g,'');
      const icon=/^[0-9a-f]+$/i.test(value)?emojiFrom(value):undefined;
      if(!icon)counts.malformed++;
      else if(!iconTargets.has(property.contentid??''))counts.unmapped++;
      else icons.set(property.contentid!,icon);
    }
    if(counts.unsupported+counts.malformed+counts.unmapped)propertyLosses.set(name,counts);
  }
  for(const [name,counts] of propertyLosses)note(`Confluence content property "${name}" did not cross`,undefined,`${counts.unsupported+counts.malformed+counts.unmapped} rows: ${counts.unsupported} unsupported, ${counts.malformed} malformed, ${counts.unmapped} without an imported current page`);

  const carriedLabels = new Set<string>();
  const labelNames = new Map(tableRows(tables, "label").map((row) => [row.labelid!, row]));
  const labelsByContent = new Map<string, string[]>();
  for (const link of tableRows(tables, "content_label")) {
    const label = labelNames.get(link.labelid ?? "");
    if (!label) { note("Confluence label link names a label the export does not carry", `confluence-label:${link.id}`); continue; }
    if (label.namespace === "my") {
      note(`Confluence personal label "${label.name}" is a member's favourite, not a page label`, `confluence-content:${link.contentid}`);
      continue;
    }
    labelsByContent.set(link.contentid!, [...(labelsByContent.get(link.contentid!) ?? []), label.name!]);
  }

  const members = confluenceMembers(tables, report);
  const knownPeople = new Set(members.map(member => member.sourceId));
  const author = (value: string | undefined, contentId: string) => {
    if (!value) return undefined;
    const sourceId = memberSourceId(value);
    if (knownPeople.has(sourceId)) return sourceId;
    note("Confluence author was absent from the user mapping; the import operator is recorded instead", contentId, sourceId);
    return undefined;
  };
  const instant = (value: string | undefined, contentId: string) => {
    const result = confluenceInstant(value);
    if (value && !result) note("Confluence timestamp was invalid; Slate used the import time", contentId, value);
    return result;
  };
  const grantsByContent = confluenceGrants(
    tables,
    (contentId) => containerOf(contentById.get(contentId)),
    (containerSourceId) => personalContainers.has(containerSourceId),
    report,
  );
  if (tableRows(tables, "content_perm_set").length) {
    note("Confluence Server content_perm_set restrictions are not read by the Cloud CSV importer", undefined, `${tableRows(tables, "content_perm_set").length} rows`);
  }

  const attachmentRows = content.filter((row) => row.contenttype === "ATTACHMENT");
  const media: ImportedMedia[] = [];
  const mediaByOwnerAndName = new Map<string, string[]>();
  const attachmentsById = new Map<string, string[]>();
  for (const path of files.keys()) {
    const match = /^attachments\/(?:[^/]+\/)?([^/]+)\/[^/]+$/.exec(path);
    if (!match) continue;
    const candidates = attachmentsById.get(match[1]!) ?? [];
    candidates.push(path);
    attachmentsById.set(match[1]!, candidates);
  }
  for (const attachment of attachmentRows) {
    const sourceId = `confluence-attachment:${attachment.contentid}`;
    if (attachment.prevver || attachment.content_status !== "current") {
      note("Confluence attachment is not a current asset", sourceId, attachment.content_status);
      continue;
    }
    const declaredOwner = attachment.pageid || attachment.parentid;
    const paths = (attachmentsById.get(attachment.contentid) ?? []).filter(candidate => {
      const parts = candidate.split("/");
      return (!attachment.version || parts.at(-1) === attachment.version) &&
        (!declaredOwner || parts.length === 3 || parts[1] === declaredOwner);
    });
    const path = paths.length === 1 ? paths[0] : undefined;
    if (!path) {
      if (paths.length) note("Confluence attachment has multiple possible archive files", sourceId);
      else reportMissingArchiveFile(report, attachment.title, sourceId);
      continue;
    }
    const pathOwner = path.split("/").length === 4 ? path.split("/")[1] : undefined;
    const ownerId = declaredOwner || pathOwner;
    const owner = ownerId ? contentById.get(ownerId) : undefined;
    if (ownerId && (!owner || owner.spaceid !== attachment.spaceid || owner.prevver ||
      !["current", "archived", "draft"].includes(owner.content_status) ||
      (!importedAsPage.has(owner.contenttype) && !importedAsEmptyPage.has(owner.contenttype)))) {
      note("Confluence attachment has no imported owner page in its source space", sourceId, ownerId);
      continue;
    }
    const ownerPageSourceId = ownerId ? `confluence-page:${ownerId}` : undefined;
    media.push({ sourceId, sourceIdentityKind: "native", ownerPageSourceId, name: attachment.title, archivePath: path, mediaType: archiveMediaType(attachment.title),source:archiveMediaSource(files,path), get bytes(){return files.get(path)!;} });
    const key = JSON.stringify([ownerPageSourceId ?? null, attachment.spaceid, attachment.title]);
    const candidates = mediaByOwnerAndName.get(key) ?? [];
    candidates.push(sourceId);
    mediaByOwnerAndName.set(key, candidates);
  }

  const publishedIds = new Set(current.map((row) => row.contentid));
  const orphanDrafts = drafts.filter((row) => !row.prevver || !publishedIds.has(row.prevver));
  const pageRows = inTreeOrder([
    ...current.filter((row) => importedAsPage.has(row.contenttype) || importedAsEmptyPage.has(row.contenttype)),
    ...orphanDrafts.filter((row) => importedAsPage.has(row.contenttype) || importedAsEmptyPage.has(row.contenttype)),
  ].filter(row => containerIds.has(`confluence-space:${row.spaceid}`)));
  const pageIds = new Map(pageRows.map((row) => [row.contentid, `confluence-page:${row.contentid}`]));
  for (const row of pageRows) {
    if (row.parentid && (!pageIds.has(row.parentid) || contentById.get(row.parentid)?.spaceid !== row.spaceid)) {
      throw new ImportError("IMPORT_FORMAT_INVALID", `Confluence page ${row.contentid} has a missing or foreign parent ${row.parentid}. Its inherited access cannot be established.`);
    }
  }
  const draftByOwner = new Map<string, ContentRow>();
  for (const row of drafts) {
    if (!row.prevver || !pageIds.has(row.prevver)) continue;
    if (draftByOwner.has(row.prevver)) {
      note("Confluence page has more than one working draft; this draft was not imported", `confluence-content:${row.contentid}`);
      continue;
    }
    draftByOwner.set(row.prevver, row);
  }
  const restrictedIds = new Set([
    ...tableRows(tables, "content_permissions").map(row => row.content_id),
    ...tableRows(tables, "content_perm_set").map(row => row.content_id ?? row.contentid),
  ]);
  const carriedVersions = new Set<string>();

  const blockStore=compactBlockStore();
  const parseBody = (contentid: string, sourceId: string): ImportedBlock[] => {
    const body = storageBodyFor(contentid);
    if (body === undefined) {
      note("No Confluence storage body was present for this page or revision", sourceId);
      return [];
    }
    if (!body) return [];
    const parsed = parseStorageFormat(body, sourceId);
    for (const construct of parsed.constructs) note(construct.label, sourceId, construct.detail);
    return blockStore.retain(parsed.blocks);
  };

  const pages: ImportedPage[] = pageRows.map((row) => {
    const sourceId = pageIds.get(row.contentid)!;
    const isFolder = importedAsEmptyPage.has(row.contenttype);
    const neverPublished = row.content_status === "draft";
    const blocks = isFolder ? [] : parseBody(row.contentid, sourceId);
    if (isFolder) note("Confluence folder imported as a page with an empty body so its tree survives", sourceId, row.title);
    if (neverPublished) note("Confluence draft was never published, so it was imported as a private draft page", sourceId, row.title);

    const revisions: ImportedRevision[] = [];
    for (const version of (historicalByOwner.get(row.contentid) ?? []).sort((left, right) => Number(left.version) - Number(right.version))) {
      if (version.contenttype !== row.contenttype || version.spaceid !== row.spaceid || restrictedIds.has(version.contentid)) {
        note("Confluence version type, space or historical restrictions cannot be matched safely to the page", `confluence-content:${version.contentid}`);
        continue;
      }
      carriedVersions.add(version.contentid);
      revisions.push({
        sourceId: `confluence-version:${version.contentid}:${version.version}`,
        sourceIdentityKind: "native",
        ordinal: Number(version.version) || undefined,
        comment: version.versioncomment || undefined,
        status: version.content_status,
        title: version.title || row.title,
        createdAt: instant(version.lastmoddate, `confluence-version:${version.contentid}`),
        authorSourceId: author(version.lastmodifier || version.creator, `confluence-version:${version.contentid}`),
        origin: "publish",
        blocks: parseBody(version.contentid, `confluence-version:${version.contentid}`),
      });
    }
    revisions.push({
      sourceId: `confluence-version:${row.contentid}:${row.version}`,
      sourceIdentityKind: "native",
      ordinal: Number(row.version) || undefined,
      comment: row.versioncomment || undefined,
      status: row.content_status,
      createdAt: instant(row.lastmoddate, sourceId),
      authorSourceId: author(row.lastmodifier || row.creator, sourceId),
      origin: neverPublished ? "autosave" : "publish",
      blocks,
    });
    const candidate = neverPublished || row.content_status === "archived" ? undefined : draftByOwner.get(row.contentid);
    const draft = candidate?.contenttype === row.contenttype && candidate.spaceid === row.spaceid && !restrictedIds.has(candidate.contentid) ? candidate : undefined;
    if (draft) {
      carriedVersions.add(draft.contentid);
      revisions.push({
        sourceId: `confluence-version:${draft.contentid}:draft`,
        sourceIdentityKind: "native",
        ordinal: undefined,
        comment: draft.versioncomment || undefined,
        status: "draft",
        title: draft.title || row.title,
        createdAt: instant(draft.lastmoddate, `confluence-version:${draft.contentid}`),
        authorSourceId: author(draft.lastmodifier || draft.creator, `confluence-version:${draft.contentid}`),
        origin: "autosave",
        blocks: parseBody(draft.contentid, `confluence-version:${draft.contentid}`),
      });
    }
    for (const revision of revisions) reportCreated(report, "version", `${row.title} v${revision.ordinal ?? "draft"}`, revision.sourceId);

    // `SHARE-004`/`LIFE-002`: a draft never carries a general grant.
    const grants = (grantsByContent.get(row.contentid) ?? []).filter((grant) => {
      if (!grant.general || !neverPublished) return true;
      note("Confluence restriction on an unpublished draft cannot become a general grant", sourceId);
      return false;
    });

    const createdAt = instant(row.creationdate, sourceId);
    const postedAt = row.contenttype === "BLOGPOST" ? createdAt : undefined;
    if (row.contenttype === "BLOGPOST" && !postedAt) note("Confluence blog post has no readable creation date, so it was imported as a page", sourceId, row.title);
    reportCreated(report, "page", row.title, sourceId);
    return {
      sourceId,
      sourceIdentityKind: "native" as const,
      parentSourceId: pageIds.get(row.parentid),
      containerSourceId: containerOf(row),
      title: row.title,
      createdAt,
      updatedAt: instant(row.lastmoddate, sourceId),
      authorSourceId: author(row.creator, sourceId),
      icon: icons.get(row.contentid),
      blocks,
      lifecycle: neverPublished ? "draft" : row.content_status === "archived" ? "archived" : draft ? "live-with-unpublished-changes" : "live",
      labels: labelsByContent.get(row.contentid) ?? [],
      properties: {},
      status: row.content_status,
      restricted: restrictedIds.has(row.contentid),
      grants,
      revisions,
      ...(postedAt ? { post: { postedAt, ...(row.creator ? { authorSourceId: memberSourceId(row.creator) } : {}) } } : {}),
    };
  });

  reviewCloudAccess(pages, members, tables, report);

  // Resolve storage references within their source space and page.
  const pagesByTitle = new Map<string, string[]>();
  for (const page of pages) {
    const key = JSON.stringify([page.containerSourceId, page.title]);
    const candidates = pagesByTitle.get(key) ?? [];
    candidates.push(page.sourceId);
    pagesByTitle.set(key, candidates);
  }
  const containersByKey = new Map(containers.map(container => [container.key, container.sourceId]));
  // Short attachment paths carry no page id. Only a unique reference within
  // the attachment’s own space can establish an owner for that older layout.
  const inferredOwners = new Map<string, Set<string>>();
  const hasUnownedMedia = media.some(asset => !asset.ownerPageSourceId);
  for (const page of pages) {
    if (!hasUnownedMedia) break;
    const space = page.containerSourceId.slice("confluence-space:".length);
    const collect = (block: ImportedBlock) => {
      for (const link of block.links) {
        if (link.kind !== "attachment" || mediaByOwnerAndName.has(JSON.stringify([page.sourceId, space, link.href]))) continue;
        const candidates = mediaByOwnerAndName.get(JSON.stringify([null, space, link.href]));
        if (candidates?.length !== 1) continue;
        const id = candidates[0]!;
        const owners = inferredOwners.get(id) ?? new Set<string>();
        owners.add(page.sourceId);
        inferredOwners.set(id, owners);
      }
    };
    walkBlocks(page.blocks, collect);
    for (const rev of page.revisions) if (rev.blocks !== page.blocks) walkBlocks(rev.blocks, collect);
  }
  const ownedMedia = media.filter(asset => {
    if (asset.ownerPageSourceId) return true;
    const owners = inferredOwners.get(asset.sourceId);
    if (owners?.size !== 1) {
      note("Confluence attachment has no unique owner page in its source space", asset.sourceId, asset.name);
      return false;
    }
    asset.ownerPageSourceId = [...owners][0]!;
    const pageId = asset.ownerPageSourceId.slice("confluence-page:".length);
    mediaByOwnerAndName.set(JSON.stringify([asset.ownerPageSourceId, contentById.get(pageId)!.spaceid, asset.name]), [asset.sourceId]);
    return true;
  });
  for (const asset of ownedMedia) reportCreated(report, "file", asset.name, asset.sourceId);
  const fixUp = (blocks: ImportedBlock[], sourceId: string, page: ImportedPage) => {
    walkBlocks(blocks, (block) => {
      for (const link of block.links) {
        if (link.kind === "page" && !link.targetSourceId) {
          const containerId = link.sourceSpaceKey ? containersByKey.get(link.sourceSpaceKey) : page.containerSourceId;
          const targets = pagesByTitle.get(JSON.stringify([containerId, link.href])) ?? [];
          if (targets.length === 1) link.targetSourceId = targets[0];
          else {
            link.kind = "external";
            note(targets.length ? "Confluence page link has an ambiguous title" : "Confluence page link names a page the export does not carry", sourceId, link.href);
          }
          continue;
        }
        if (link.kind === "attachment" && !link.targetSourceId) {
          const targets = mediaByOwnerAndName.get(JSON.stringify([page.sourceId, page.containerSourceId.slice("confluence-space:".length), link.href])) ?? [];
          if (targets.length === 1) {
            link.targetSourceId = targets[0];
            if (block.kind === "media") block.mediaSourceId = targets[0];
          } else {
            link.kind = "external";
            if (targets.length) note("Confluence attachment name is ambiguous on this page", sourceId, link.href);
            else reportMissingArchiveFile(report, link.href, sourceId);
          }
          continue;
        }
        // Cloud exports don't attest an origin. An absolute URL's numeric id
        // may belong to a different site. Keep the original external URL.
        if (!/^\/(?![\/\\])/.test(link.href)) continue;
        const contentid = link.href.match(/\/pages\/(\d+)/)?.[1] ?? link.href.match(/[?&]pageId=(\d+)/i)?.[1];
        const target = contentid ? pageIds.get(contentid) : undefined;
        if (target) { link.kind = "page"; link.targetSourceId = target; }
      }
      if (block.kind === "media" && !block.links.some((link) => link.kind === "attachment" && link.targetSourceId)) {
        block.kind = "link" satisfies ImportBlockKind;
        note("Confluence image is hosted outside the archive, so it was imported as a link", sourceId, block.links[0]?.href);
      }
    });
  };
  for (const page of pages) {
    fixUp(page.blocks, page.sourceId, page);
    for (const revision of page.revisions) if (revision.blocks !== page.blocks) fixUp(revision.blocks, revision.sourceId, page);
  }

  for (const row of content) {
    // Every row is accounted for: a blank or foreign space id, a version of
    // something that was not imported, and every content type with no home.
    if (!row.spaceid || !containerIds.has(`confluence-space:${row.spaceid}`)) containerOf(row);
    if (pageIds.has(row.contentid) || carriedVersions.has(row.contentid) || row.contenttype === "ATTACHMENT") continue;
    if (!["current", "archived", "historical", "draft"].includes(row.content_status)) continue;
    if (row.prevver || row.content_status === "historical") {
      const reason = !pageIds.has(row.prevver)
        ? `Confluence ${row.contenttype.toLowerCase()} version belongs to content that was not imported`
        : "Confluence version has no matching imported working draft or revision";
      note(reason, `confluence-content:${row.contentid}`, row.title || undefined);
      continue;
    }
    if (!namedNotImported.has(row.contenttype)) { note(`Confluence content type ${row.contenttype} is unknown to this importer`, `confluence-content:${row.contentid}`, row.title); continue; }
    note(`Confluence ${row.contenttype.toLowerCase()} has no Slate equivalent`, `confluence-content:${row.contentid}`, row.title || undefined);
  }
  for (const whiteboard of tableRows(tables, "whiteboardContentIds")) {
    note(`Confluence whiteboard canvas for ${whiteboard.contenttype?.toLowerCase()} content`, `confluence-content:${whiteboard.contentid}`, whiteboard.referenceid);
  }
  for (const path of files.keys()) {
    if (path.startsWith("whiteboards/")) note("Confluence whiteboard canvas payload was not imported", undefined, path);
  }
  for (const [contentId, types] of bodiesByContent) {
    for (const [type, body] of types) {
      if (type === storageBodyType && storageBodiesRead.has(contentId)) continue;
      const reason = type === storageBodyType ? "Confluence storage body has no imported page or revision"
        : `Confluence body type ${type} is a plugin payload, not storage format`;
      note(reason, `confluence-body:${body.bodycontentid || contentId + ":" + type}`, `confluence-content:${contentId}`);
    }
  }
  for (const assignment of tableRows(tables, "content_label")) {
    if (pageIds.has(assignment.contentid!) && labelNames.get(assignment.labelid!)?.namespace !== "my") carriedLabels.add(assignment.labelid!);
    if (!pageIds.has(assignment.contentid!)) note("Confluence label assignment has no imported page",
      `confluence-label-assignment:${assignment.id}`, assignment.contentid);
  }
  for (const [id,label] of labelNames) {
    if (!carriedLabels.has(id)) note("Confluence label has no imported page assignment", `confluence-label:${id}`, label.name);
  }
  for (const permission of tableRows(tables, "content_permissions")) {
    if (!pageIds.has(permission.content_id!)) note("Confluence restriction has no imported page",
      `confluence-permission:${permission.permission_id}`, permission.content_id);
  }
  const readTables = new Set(["spaces","content","bodycontent","user_mapping","label","content_label","content_permissions",
    "content_perm_set","contentproperties","spacepermissions","spacerole_assignments","whiteboardContentIds"]);
  for (const [name, table] of tables) {
    if (readTables.has(name) || !table.rows.length) continue;
    if (!name.startsWith("AO_")) {
      note("Confluence source table was retained only in the archive", `confluence-table:${name}`, `${table.rows.length} rows`);
      continue;
    }
    note(
      name === "AO_BAF3AA_AOINLINE_TASK"
        ? `Confluence app table ${name} was not read; its inline tasks came from the page bodies instead`
        : `Confluence app table ${name} was not imported`,
      undefined,
      `${table.rows.length} rows`,
    );
  }
  for (const row of tableRows(tables, "spacepermissions")) {
    note("Confluence space permission was not imported; the destination space starts private", `confluence-space-permission:${row.permid}`, row.permtype);
  }
  for (const row of tableRows(tables, "spacerole_assignments")) {
    note("Confluence space role was not imported; the destination space starts private", `confluence-space-role:${row.row_id}`, row.role_id);
  }
  if (tableRows(tables, "spacepermissions").length || tableRows(tables, "spacerole_assignments").length) {
    reportWarning(report, "Confluence space permissions and role assignments were not imported; every restriction stays container-scoped", defaultContainer);
  }
  if (!content.some((row) => row.versioncomment)) {
    reportWarning(report, "No content row in this export carries a version comment, so no revision arrived with one", defaultContainer);
  }
  if (descriptor.backupAttachments === "true" && !attachmentRows.length) {
    reportWarning(report, "The export declares attachments were backed up but carries no attachment content rows", defaultContainer);
  }
  if (descriptor.exportFormat && descriptor.exportFormat !== "csv") {
    reportWarning(report, `The export descriptor declares format "${descriptor.exportFormat}"`, undefined, descriptor.exportFormat);
  }

  return { format: "confluence-space", sourceName: source.name, containers, members, pages, databases: [], records: [], media: ownedMedia, report, sourceRows: Object.fromEntries([...tables].map(([name, table]) => [name, table.rows.length])) };
}
