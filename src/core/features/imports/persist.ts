import {prepareImportedComments} from './comment-plan';
import {importCreationPlan} from './creation-plan';
import type {PrincipalMapping} from "./principal-mapping";
import {CompactStringMap} from './compact-string-map';
import type {FeatureContext} from '../../app/feature-context';
import {ApiProblem} from '../../app/problems';
import {requestHash,mutationGuard} from '../../app/operations';
import {createUlid} from '../../shared/ulid';
import {prepareCreateContainer,authorizeContainerCreation} from '../containers/service';
import {destination,readPage} from '../pages/service';
import {prepareImportedPageMetadata} from '../pages/import-metadata';
import {revisionStatement} from '../pages/repository';
import {prepareImportedMedia} from '../media/service';
import {prepareImportedDatabase,prepareImportedRecord} from '../databases/import-plan';
import {fieldTypes,type Field,type Values} from '../databases/values';
import type {NormalizedImport,ImportedBlock,ImportedContainer,ImportedGrant,ImportedPage} from './types';
import {importBlocks,resolveImportLinks} from './blocks';
import {prepareImportGrants,prepareImportPrincipals} from './principals';
const grantLevels = ['view', 'comment', 'edit', 'full'] as const;
const principalKey = (kind: string, id: string) => JSON.stringify([kind, id]);

function reviewedContainerGrants(container: ImportedContainer, destinationIds: Map<string, string>, actorId: string) {
 const strongest = new Map<string, ImportedGrant>();
 for (const grant of container.grants) {
  if (grant.general && container.personal) continue;
  const id = grant.general ? grant.principalSourceId : destinationIds.get(principalKey(grant.principalKind, grant.principalSourceId));
  if (!id || grant.principalKind === 'member' && id === actorId) continue;
  const key = principalKey(grant.principalKind, id);
  const previous = strongest.get(key);
  if (!previous || grantLevels.indexOf(grant.level) > grantLevels.indexOf(previous.level)) strongest.set(key, grant);
 }
 return strongest;
}

export async function prepareImportPlan(ctx:FeatureContext,jobId:string,parsed:NormalizedImport,target?:{pageId:string;expectedRevisionId:string},mappings:PrincipalMapping[]=[],stageMedia=true){
 // Historical arrival preserves source authorship; it is not an interactive authoring session.
 ctx={...ctx,contentOrigin:'historical-import'};
 const creation=importCreationPlan(),prepareCreatePage=creation.page;
 const parent=target?await readPage(ctx,target.pageId):null;const authorize=async()=>{if(parent){await destination(ctx,parent.page.containerId,parent.page.id);}else await authorizeContainerCreation(ctx);};await authorize();const ids=new CompactStringMap(mappings.map(m=>[`${m.kind}:${m.sourceId}`,m.targetId]));const prefix=(await requestHash(jobId)).slice(0,16);const idFor=(kind:string,id:string)=>{const key=`${kind}:${id}`;if(!ids.has(key))ids.set(key,`${prefix}:${kind}:${ids.size}`);return ids.get(key)!;};
 const mediaSources:{storageKey:string;contentType:string;sizeBytes:number;entry:import('./archive-r2').RetainedZipEntry}[]=[];
 const statements:D1PreparedStatement[]=[],pendingFiles:D1PreparedStatement[]=[],stagedKeys:string[]=[];const pageIds=new Set<string>();const counts={containers:0,pages:0,databases:0,records:0,files:0,versions:0};
 try{
 if(target)statements.push(mutationGuard(ctx.db,'SELECT revision_id=? AND deleted_at IS NULL FROM pages WHERE id=?',[target.expectedRevisionId,target.pageId]));
 for(const database of parsed.databases){if(database.pageSourceId)ids.set(`database-page:${database.sourceId}`,idFor('page',database.pageSourceId));ids.set(`page:${database.sourceId}`,idFor('database-page',database.sourceId));}
 statements.push(...prepareImportPrincipals(ctx,parsed,idFor,mappings));
 const destinationIds=new Map(mappings.map(mapping=>[principalKey(mapping.kind,mapping.sourceId),mapping.targetId]));
 const reviewedGrants=new Map<string,Map<string,ImportedGrant>>();
 const containerBySource=new Map(parsed.containers.map(container=>[container.sourceId,container]));
 for(const container of parsed.containers){
  const reviewed=container.spacePermissions===undefined?undefined:reviewedContainerGrants(container,destinationIds,ctx.actor.id);
  if(reviewed)reviewedGrants.set(container.sourceId,reviewed);
  if(parent){
   ids.set(`container:${container.sourceId}`,parent.page.containerId);
   if(reviewed)parsed.report.warnings.push({kind:'container',sourceId:container.sourceId,label:container.name,detail:'Imported as child pages with restricted inheritance. Space grants require an import into a new container.'});
   continue;
  }
  const id=idFor('container',container.sourceId);
  const plan=await prepareCreateContainer(ctx,{operationKey:jobId,id,name:container.name,key:null,visibility:'private'},createUlid());
  const grants=reviewed?[...reviewed.values()]:container.grants;
  statements.push(...plan.statements,...prepareImportGrants(ctx,'container',id,id,grants,container.personal,idFor));
  counts.containers++;creation.container(id);
  if(container.personal)parsed.report.warnings.push({kind:'container',sourceId:container.sourceId,label:container.name,detail:'Imported as a private container owned by the importing member; historical personal ownership does not activate source accounts.'});
 }
 const appliedPageGrants=new Map<string,ImportedGrant[]>();
 const restrictedAncestors=new Map<string,Set<string>>();
 resolveImportLinks(parsed,sourceId=>idFor('page',sourceId));
 const ordered:ImportedPage[]=[];const remaining=new Map(parsed.pages.map(p=>[p.sourceId,p]));while(remaining.size){let moved=0;for(const [id,page]of remaining){if(!page.parentSourceId||!remaining.has(page.parentSourceId)){ordered.push(page);remaining.delete(id);moved++;}}if(!moved)throw new ApiProblem(400,'IMPORT_TREE_CYCLE','Archive page tree is cyclic.');}
 // XML media has an explicit content owner. Other formats retain reference inference.
 function uses(blocks:ImportedBlock[],sourceId:string):boolean{return blocks.some(b=>b.mediaSourceId===sourceId||b.links.some(l=>l.targetSourceId===sourceId)||uses(b.children,sourceId));}
 for(const media of parsed.media){const explicitOwner=parsed.format==='confluence-space'?media.ownerPageSourceId:undefined;const owners=explicitOwner!==undefined?ordered.filter(p=>p.sourceId===explicitOwner):ordered.filter(p=>p.coverMediaSourceId===media.sourceId||uses(p.blocks,media.sourceId));if(explicitOwner===undefined&&!owners.length&&ordered[0])owners.push(ordered[0]);if(!owners.length){parsed.report.unmapped.push({kind:'file',sourceId:media.sourceId,label:media.name,detail:'No page can own this attachment; original retained in archive.'});continue;}for(const owner of owners){const plan=await prepareImportedMedia(ctx,{operationKey:jobId,pageId:idFor('page',owner.sourceId),name:media.name,contentType:media.mediaType,...(media.source?{source:media.source}:{bytes:media.bytes})},stageMedia);if(!stageMedia){if(!media.source?.retained)throw new Error('Reviewed media requires retained archive coordinates.');mediaSources.push({storageKey:plan.storageKey,contentType:media.mediaType,sizeBytes:plan.value.sizeBytes,entry:media.source.retained});}ids.set(`file:${owner.sourceId}:${media.sourceId}`,plan.id);if(!ids.has(`file:${media.sourceId}`))ids.set(`file:${media.sourceId}`,plan.id);stagedKeys.push(plan.storageKey);pendingFiles.push(...plan.statements);counts.files++;}}
 // A post's author is a mapped or historical member only when the archive names them.
 const knownMembers=new Set([...parsed.members.map(m=>m.sourceId),...mappings.filter(m=>m.kind==='member').map(m=>m.sourceId)]);
 const scopedIds=(pageId:string)=>(kind:string,id:string)=>kind==='file'?ids.get(`file:${pageId}:${id}`)??idFor(kind,id):idFor(kind,id);
 const mappedOwners=new Map(mappings.filter(mapping=>mapping.kind==='member').map(mapping=>[mapping.sourceId,mapping.targetId]));
 const recordByPage=new Map(parsed.records.filter(r=>r.pageSourceId).map(r=>[r.pageSourceId!,r]));
 for(const page of ordered){
 const container=containerBySource.get(page.containerSourceId);
 const spaceGrants=reviewedGrants.get(page.containerSourceId);
 const ancestor=page.parentSourceId?restrictedAncestors.get(page.parentSourceId):undefined;
 const restricted=page.restricted||page.grants.some(grant=>!grant.general)||!!(parent&&spaceGrants&&!page.parentSourceId);
 let pageGrants=page.grants;
 if(spaceGrants&&restricted){
  const audience=new Set<string>();
  // Native restricted pages cut off ancestor grants. Preserve each source
  // boundary by intersecting the direct audience with the reviewed audiences.
  pageGrants=page.grants.flatMap(grant=>{
   const id=destinationIds.get(principalKey(grant.principalKind,grant.principalSourceId));
   if(!id||grant.general||grant.principalKind==='member'&&id===ctx.actor.id)return [];
   const key=principalKey(grant.principalKind,id);
   if(parent||ancestor&&!ancestor.has(key)){
    const boundary=parent?'the existing destination page':'a restricted Confluence ancestor';
    parsed.report.unmapped.push({kind:'page',sourceId:page.sourceId,label:page.title,detail:`Restriction for ${grant.principalSourceId} was omitted to preserve access at ${boundary}.`});
    return [];
   }
   const spaceGrant=spaceGrants.get(key);
   if(!spaceGrant){
    parsed.report.unmapped.push({kind:'page',sourceId:page.sourceId,label:page.title,detail:`Restriction for ${grant.principalSourceId} requires a reviewed space grant to the same principal.`});
    return [];
   }
   audience.add(key);
   if(grantLevels.indexOf(grant.level)>grantLevels.indexOf(spaceGrant.level)){
    parsed.report.warnings.push({kind:'page',sourceId:page.sourceId,label:page.title,detail:`Restriction for ${grant.principalSourceId} was capped at the reviewed space grant (${spaceGrant.level}).`});
    return [{...grant,level:spaceGrant.level}];
   }
   return [grant];
  });
  restrictedAncestors.set(page.sourceId,audience);
  appliedPageGrants.set(page.sourceId,pageGrants);
 }else if(ancestor){
  restrictedAncestors.set(page.sourceId,ancestor);
 }
 let statusKey:string|null=null;if(page.status){const status=await ctx.db.prepare('SELECT key FROM status_entries WHERE workspace_id=? AND key=? AND requires_verification=0 AND retired_at IS NULL').bind(ctx.actor.workspaceId,page.status).first<{key:string}>();statusKey=status?.key??null;if(!statusKey)parsed.report.unmapped.push({kind:'construct',sourceId:page.sourceId,label:page.status,detail:'Original status retained in source archive and revision history; no matching active unverified destination status was granted.'});}const containerId=idFor('container',page.containerSourceId);const record=recordByPage.get(page.sourceId);const blocks=importBlocks(page.blocks,scopedIds(page.sourceId),parsed.media);const revisionId=createUlid();const pageId=idFor('page',page.sourceId);pageIds.add(pageId);
 const ownerSourceId=page.guruCard?.ownerSourceId;
 const ownerMemberId=ownerSourceId?mappedOwners.get(ownerSourceId)??null:null;
 if(ownerSourceId&&!ownerMemberId)parsed.report.warnings.push({kind:'page',sourceId:page.sourceId,label:page.title,detail:'The Guru owner has no reviewed Slate member mapping. The card needs an owner.'});
 const plan=await prepareCreatePage(ctx,{operationKey:jobId,id:pageId,containerId,parentPageId:page.parentSourceId?idFor('page',page.parentSourceId):parent?.page.id??null,title:page.title,pageKind:record?'record':'page',guruCard:page.guruCard?.verification,treePosition:page.sourcePosition===undefined?undefined:`${ctx.now}:${String(page.sourcePosition).padStart(8,'0')}`,databaseId:record?idFor('database',record.databaseSourceId):null,lifecycle:page.lifecycle==='draft'?'draft':'live',blocks,properties:{...page.display,...(page.guruCard?{ownerMemberId}:{}),labels:page.labels,icon:page.icon??null,coverFileId:page.coverMediaSourceId?scopedIds(page.sourceId)('file',page.coverMediaSourceId):null,statusKey}},revisionId,page.post?{postedAt:page.post.postedAt,authorMemberId:page.post.authorSourceId&&knownMembers.has(page.post.authorSourceId)?idFor('member',page.post.authorSourceId):null}:undefined);statements.push(...plan.statements,...prepareImportGrants(ctx,'page',pageId,containerId,pageGrants,container?.personal??false,idFor));statements.push(...prepareImportedPageMetadata(ctx,pageId,{accessInheritance:restricted?'restricted':'inherit',lifecycle:page.lifecycle==='scheduled'?'draft':page.lifecycle}));if(restricted)statements.push(...prepareImportGrants(ctx,'page',pageId,containerId,[{principalKind:'member',principalSourceId:'importing-actor',level:'full',general:false}],false,(kind,id)=>id==='importing-actor'?ctx.actor.id:idFor(kind,id)));counts.pages++;counts.versions++;if(page.comments)statements.push(...prepareImportedComments(ctx,page.comments,pageId,revisionId,idFor));
 for(const revision of page.revisions){const historical=importBlocks(revision.blocks,(kind,id)=>kind==='block'?idFor(kind,`${revision.sourceId}:${id}`):scopedIds(page.sourceId)(kind,id),parsed.media).map(b=>({...b,parentBlockId:b.parentBlockId??null,pageId,revisionId:createUlid()}));statements.push(await revisionStatement({...ctx,now:revision.createdAt??ctx.now},pageId,idFor('revision',revision.sourceId),{blocks:historical,properties:{title:revision.title??page.title,icon:page.icon??null,coverFileId:null,ownerMemberId:ctx.actor.id,statusKey:revision.status??null,labels:revision.labels??page.labels,typeface:'default',smallText:false,fullWidth:false}},revision.origin,revision.ordinal??null,revision.label&&revision.comment?`${revision.label} — ${revision.comment}`:revision.label??revision.comment??null));counts.versions++;}
 if(Object.keys(page.properties).length)parsed.report.warnings.push({kind:'page',sourceId:page.sourceId,label:page.title,detail:`Source property ledger retained in report: ${JSON.stringify(page.properties)}`});
 }
 const databases=new Map<string,{id:string;fields:Field[]}>();for(const database of parsed.databases){const id=idFor('database',database.sourceId),pageId=idFor('database-page',database.sourceId);const page=database.pageSourceId?{statements:[]}:await prepareCreatePage(ctx,{operationKey:jobId,id:pageId,containerId:idFor('container',database.containerSourceId),parentPageId:database.parentSourceId?idFor('page',database.parentSourceId):parent?.page.id??null,title:database.title,lifecycle:'live'},createUlid());statements.push(...page.statements);const fields:Field[]=database.fields.map((field,n)=>{const supported=field.type==='title'||fieldTypes.includes(field.type as never);if(!supported)parsed.report.unmapped.push({kind:'construct',sourceId:field.sourceId,label:field.name,detail:`Unsupported field type ${field.type}; retained as text with original configuration in archive.`});return {id:idFor('field',field.sourceId),name:field.name,type:field.type==='title'?'text':supported?field.type as Field['type']:'text',config:{...(field.options?{options:field.options}:{}),importedConfiguration:field.rawConfiguration??null},position:n};});statements.push(...prepareImportedDatabase(ctx,{id,pageId,revisionId:createUlid(),fields,records:[]}));databases.set(database.sourceId,{id,fields});counts.databases++;if(!database.pageSourceId){pageIds.add(pageId);counts.pages++;counts.versions++;}}
 for(const record of parsed.records){const database=databases.get(record.databaseSourceId);if(!database)throw new ApiProblem(400,'IMPORT_DATABASE_MISSING','Record database is missing.');const pageId=record.pageSourceId?idFor('page',record.pageSourceId):idFor('record-page',record.sourceId);pageIds.add(pageId);if(!record.pageSourceId){const sourceDb=parsed.databases.find(d=>d.sourceId===record.databaseSourceId)!;const title=String(Object.values(record.fields)[0]??'Imported record');const page=await prepareCreatePage(ctx,{operationKey:jobId,id:pageId,containerId:idFor('container',sourceDb.containerSourceId),parentPageId:idFor('database-page',record.databaseSourceId),databaseId:database.id,pageKind:'record',title,lifecycle:'live',blocks:importBlocks(record.blocks,idFor,parsed.media),properties:{labels:record.labels}},createUlid());statements.push(...page.statements);counts.pages++;counts.versions++;}const values:Values={};for(const [key,value]of Object.entries(record.fields)){const sourceField=parsed.databases.find(d=>d.sourceId===record.databaseSourceId)!.fields.find(f=>f.sourceId===key||f.name===key);if(sourceField)values[idFor('field',sourceField.sourceId)]=value;else parsed.report.unmapped.push({kind:'construct',sourceId:record.sourceId,label:key,detail:`Unmapped record value: ${JSON.stringify(value)}`});}statements.push(...prepareImportedRecord(ctx,{databaseId:database.id,pageId,revisionId:createUlid(),values}));counts.records++;}
 statements.push(...pendingFiles);for(const [key,id]of ids){const split=key.indexOf(':');statements.push(ctx.db.prepare('INSERT INTO federation_import_mappings (id,import_job_id,source_kind,source_id,target_kind,target_id,created_at) VALUES (?,?,?,?,?,?,?)').bind(createUlid(),jobId,key.slice(0,split),key.slice(split+1),key.slice(0,split),id,ctx.now));}
 for(const entry of parsed.report.created){if(entry.sourceId)entry.targetId=ids.get(`${entry.kind==='version'?'revision':entry.kind}:${entry.sourceId}`);}
 return {statements,counts,authorize,stagedKeys,mediaSources,pageIds:[...pageIds],appliedPageGrants};
 }catch(error){if(stageMedia)for(const key of stagedKeys)await ctx.files.delete(key);throw error;}
}
