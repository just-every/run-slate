import type { ImportedPage, NormalizedImport } from '../types';

/** Plan database pages before their children, including CSV-only databases.
 * Keep the parser's source census independent of the native pages Slate adds. */
export function notionDatabasePages(source: NormalizedImport): NormalizedImport {
  const pages = [...source.pages];
  const recordParents = new Map<string,string>();
  const hosts = new Map(source.pages.map(page => [page.sourceId,page]));
  const databases = source.databases.map(database => {
    const exported = database.sourceIdentityKind === 'native'
      ? hosts.get(database.sourceId.replace(/^notion-database:/,'notion-page:'))
      : undefined;
    const pageSourceId = exported?.sourceId ?? database.sourceId + ':page';
    if (!exported) pages.push({
      sourceId:pageSourceId, sourceIdentityKind:'path-derived', title:database.title,
      containerSourceId:database.containerSourceId,parentSourceId:database.parentSourceId,
      lifecycle:'live',blocks:[],properties:{},grants:[],revisions:[],labels:[],
    });
    return {...database,pageSourceId};
  });
  const dbPages = new Map(databases.map(db => [db.sourceId,db.pageSourceId]));
  for (const record of source.records) {
    if (record.pageSourceId) recordParents.set(record.pageSourceId,dbPages.get(record.databaseSourceId)!);
  }
  return {...source,databases,pages:pages.map((page): ImportedPage => recordParents.has(page.sourceId)
    ? {...page,parentSourceId:recordParents.get(page.sourceId)} : page)};
}
