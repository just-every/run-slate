import {beginImportErasure} from './retire-custody';
import {completeErasure} from '../archive/erasure-cleanup';
import {runLegacyImport} from './legacy-run';
export {runLegacyImport} from './legacy-run';
import {prepareEraseImportCustody} from './erase-custody';
import {prepareInvalidateExports} from '../portability/invalidation';
import {identityRevision} from '../workspace/revisions';
import type {FeatureContext} from '../../app/feature-context';
import {ApiProblem} from '../../app/problems';
import {commitOperation,mutationGuard,requestHash} from '../../app/operations';
import {currentSubject} from '../sharing/current-access';
import {createUlid} from '../../shared/ulid';
import {assertImportSourceSize} from './safety';
import {isReviewedArchive,type ImportFormat,type ImportSourceFile} from './types';
import {requirePageLevel} from '../sharing/current-access';
export interface ImportJob {import_generation:number;created_at:string;plan_key:string|null;mapping_json:string;kit_id:string|null;native_published:number;progress_json:string;id:string;workspace_id:string;actor_id:string;request_hash:string;archive_key:string;format:ImportFormat;filename:string;state:string;revision_id:string;report_json:string;counts_json:string;destination_page_id:string|null;expected_page_revision_id:string|null;destination_mode:string|null}
export function requireImportDestination(format:ImportFormat,destination:unknown) {
 if(format==='guru-collection'&&destination)throw new ApiProblem(400,'GURU_COLLECTION_DESTINATION','Import a Guru collection into the workspace from Settings.');
}
export async function readImport(ctx:FeatureContext,id:string){await currentSubject(ctx);const job=await ctx.db.prepare('SELECT * FROM federation_imports WHERE id=? AND workspace_id=? AND actor_id=?').bind(id,ctx.actor.workspaceId,ctx.actor.id).first<ImportJob>();if(!job)throw new ApiProblem(404,'NOT_FOUND','Not found.');return job;}
export async function startImport(ctx:FeatureContext,input:{operationKey:string;format:ImportFormat;source:ImportSourceFile;destination?:{pageId:string;expectedRevisionId:string;mode:'append'|'children'}}){
 requireImportDestination(input.format,input.destination);
 await currentSubject(ctx);if(input.destination)await requirePageLevel(ctx,input.destination.pageId,'edit');const hash=await requestHash({format:input.format,name:input.source.name,destination:input.destination,bytes:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',input.source.bytes as Uint8Array<ArrayBuffer>)))});
 const prior=await ctx.db.prepare('SELECT id,request_hash FROM federation_imports WHERE workspace_id=? AND actor_id=? AND operation_key=?').bind(ctx.actor.workspaceId,ctx.actor.id,input.operationKey).first<{id:string;request_hash:string}>();if(prior){if(prior.request_hash!==hash)throw new ApiProblem(409,'OPERATION_KEY_CONFLICT','The operation key names a different archive.');return readImport(ctx,prior.id);}
 // Parsing validates untrusted archive structure and extraction bounds before admission.
 assertImportSourceSize(input.source);const id=createUlid(),key=`federation/imports/${id}/original`;await ctx.files.put(key,input.source.bytes as Uint8Array<ArrayBuffer>,{httpMetadata:{contentType:input.source.mediaType??'application/octet-stream'}});
 try{return (await commitOperation(ctx,{operationKey:input.operationKey,action:'imports.stage',request:{hash},authorize:async()=>{await currentSubject(ctx);},prepare:async({revisionId})=>({entity:{id,kind:'import',revisionId},value:{id,state:'queued'},statements:[await identityRevision(ctx,revisionId,'import',id,{format:input.format,name:input.source.name,state:'queued',hash}),ctx.db.prepare("INSERT INTO federation_imports (id,workspace_id,actor_id,operation_key,request_hash,archive_key,format,filename,state,report_json,revision_id,created_at,updated_at,destination_page_id,expected_page_revision_id,destination_mode) VALUES (?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?)").bind(id,ctx.actor.workspaceId,ctx.actor.id,input.operationKey,hash,key,input.format,input.source.name,'{}',revisionId,ctx.now,ctx.now,input.destination?.pageId??null,input.destination?.expectedRevisionId??null,input.destination?.mode??null)]})})).value;}catch(error){await ctx.files.delete(key);throw error;}
}
/** Recovery only for an interrupted claim; live jobs are bounded by Worker request lifetime. */
export async function recoverImports(ctx:FeatureContext){await currentSubject(ctx);const cutoff=new Date(Date.parse(ctx.now)-15*60*1000).toISOString();await ctx.db.prepare("UPDATE federation_imports SET state='failed',report_json=?,updated_at=? WHERE workspace_id=? AND actor_id=? AND state='running' AND kit_id IS NULL AND updated_at<?").bind(JSON.stringify({failure:'INTERRUPTED',message:'No tree was published; retry the retained archive.'}),ctx.now,ctx.actor.workspaceId,ctx.actor.id,cutoff).run();}
export async function deleteImportArchive(ctx:FeatureContext,input:{id:string;operationKey:string;expectedRevisionId:string}){const erasure=beginImportErasure(ctx,input.operationKey);ctx=erasure.ctx;const result=await commitOperation(ctx,{commit:erasure.commit,operationKey:input.operationKey,action:'imports.delete-archive',request:input,authorize:async()=>{await readImport(ctx,input.id);},prepare:async({revisionId})=>({entity:{id:input.id,kind:'import',revisionId},value:{id:input.id,state:'deleted'},statements:[...prepareInvalidateExports(ctx),await identityRevision(ctx,revisionId,'import',input.id,{state:'deleted'}),mutationGuard(ctx.db,"SELECT revision_id=? AND state NOT IN ('running','preparing','indexing','undoing') FROM federation_imports WHERE id=?",[input.expectedRevisionId,input.id]),...prepareEraseImportCustody(ctx,'SELECT id FROM federation_imports WHERE id=?',[input.id]),ctx.db.prepare("UPDATE federation_imports SET state='deleted',revision_id=?,updated_at=? WHERE id=?").bind(revisionId,ctx.now,input.id)]})});await completeErasure(ctx);return result;}

/** Direct callers retain the document API; space imports require public review. */
export async function runImport(ctx:FeatureContext,id:string){const job=await readImport(ctx,id);if(job.state==='completed')return job;if(isReviewedArchive(job.format)&&job.destination_mode!=='append')throw new ApiProblem(409,'IMPORT_PREVIEW_REQUIRED','Review the space import through its public route before applying it.');return runLegacyImport(ctx,id);}
