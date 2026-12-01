import {statusVocabularyCase} from './status-vocabulary.case';
import { lifecycleJourney } from './lifecycle';
import {runContentCases,fixture as repairFixture,page as repairPage,paragraph as repairParagraph} from './journeys';
import {collaborationSnapshot,updatePresence,refreshPresence} from '../../../src/core/features/collaboration/service';
import { createSuggestionsRoutes } from '../../../src/core/features/suggestions/routes';
import { createSharingRoutes } from '../../../src/core/features/sharing/routes';
import { beforeEach,it,expect } from 'vitest';
import { resetDeployment } from '../../e2e/setup/reset-deployment';
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import type { AppEnvironment,AuthenticatedMember } from '../../../src/core/app/types';
import { ApiProblem } from '../../../src/core/app/problems';
import { createPagesRoutes } from '../../../src/core/features/pages/routes';
import { createContainersRoutes } from '../../../src/core/features/containers/routes';
import { createRevisionsRoutes } from '../../../src/core/features/versions/routes';
import { createCommentsRoutes } from '../../../src/core/features/comments/routes';
import { createStatusRoutes } from '../../../src/core/features/page-status/routes';
import { createMediaRoutes } from '../../../src/core/features/media/routes';
import { createPublishingRoutes,createPublicPagesRoutes } from '../../../src/core/features/publishing/routes';
import { createArchiveRoutes } from '../../../src/core/features/archive/routes';
import { createUlid } from '../../../src/core/shared/ulid';
import { createApi } from '../../../src/core/app/hono';
import { sessionFor, seedWorkspace, seedMember, seedContainer, seedContainerGrant } from '../../e2e/setup/fixtures';
import { contentLimits } from '../../../src/core/features/editor/limits';
const now=new Date().toISOString();
beforeEach(resetDeployment);
async function fixture(){const w=createUlid(),a=createUlid(),b=createUlid();await env.DB.prepare('INSERT INTO workspaces(id,name,mark,created_at,updated_at,revision_id) VALUES (?,?,?,?,?,?)').bind(w,'Content test','C',now,now,createUlid()).run();for(const id of [a,b])await env.DB.prepare("INSERT INTO members(id,workspace_id,email,display_name,initials,role,created_at,updated_at) VALUES (?,?,?,?,?,'owner',?,?)").bind(id,w,`${id}@test.invalid`,id,'CT',now,now).run();const actors=new Map([a,b].map(id=>[id,{id,workspaceId:w,workspaceName:'Content test',email:`${id}@test.invalid`,displayName:id,initials:'CT',role:'owner'} as AuthenticatedMember]));const app=new Hono<AppEnvironment>();app.use('*',async(c,next)=>{const actor=actors.get(c.req.header('x-test-actor')??'');if(actor)c.set('member',actor);await next();});app.onError((e,c)=>e instanceof ApiProblem?c.json({code:e.code,message:e.message,details:e.details},e.status):c.json({code:'ERROR',message:e.message},500));app.route('/api/suggestions',createSuggestionsRoutes());app.route('/api/sharing',createSharingRoutes());app.route('/api/pages',createPagesRoutes());app.route('/api/containers',createContainersRoutes());app.route('/api/revisions',createRevisionsRoutes());app.route('/api/comments',createCommentsRoutes());app.route('/api/status',createStatusRoutes());app.route('/api/media',createMediaRoutes());app.route('/api/publishing',createPublishingRoutes());app.route('/api/archive',createArchiveRoutes());app.route('/p',createPublicPagesRoutes());const request=async(method:string,path:string,body?:unknown,actor=a)=>{const r=await app.request(`https://local.test${path}`,{method,headers:{'content-type':'application/json','x-test-actor':actor},body:body===undefined?undefined:JSON.stringify(body)},env);const data=await r.json<any>();return {status:r.status,data};};const container=await request('POST','/api/containers',{operationKey:createUlid(),name:'Team'});expect(container.status,JSON.stringify(container.data)).toBe(200);return {w,a,b,actors,app,request,containerId:container.data.value.id};}
/** Native HTTP author journey; identity fixtures never supply successful content responses. */
async function commentAuthorshipJourney() {
 const {workspaceId}=await seedWorkspace();
 const owner=(await seedMember(workspaceId,{role:'owner',email:'synthetic-slate-owner@example.test',displayName:'Casey Owner',isSetupOwner:true})).memberId;
 const authors=await Promise.all(['Alex','Morgan'].map(async name=>(await seedMember(workspaceId,{role:'member',email:`synthetic-slate-${name.toLowerCase()}@example.test`,displayName:name})).memberId));
 const cookies=new Map(await Promise.all([owner,...authors].map(async id=>[id,await sessionFor(id,{freshProof:true})] as const)));
 const origin=new URL(String(env.APP_URL)).origin,app=createApi();
 const request=async(actor:string,method:string,path:string,input?:unknown)=>{
  const response=await app.request(origin+path,{method,headers:{cookie:cookies.get(actor)!,origin,'content-type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)},env);
  return {status:response.status,data:await response.json<any>()};
 };
 const ok=async(actor:string,method:string,path:string,input?:unknown)=>{const result=await request(actor,method,path,input);expect(result.status,JSON.stringify(result.data)).toBe(200);return result.data;};
 const container=(await ok(owner,'POST','/api/containers',{operationKey:createUlid(),name:'Comment handover',visibility:'private'})).value.id;
 const pageId=(await ok(owner,'POST','/api/pages',{operationKey:createUlid(),containerId:container,title:'Shift discussion'})).value.pageId;
 for(const author of authors){
  await ok(owner,'POST','/api/sharing',{operationKey:createUlid(),targetKind:'page',targetId:pageId,principalKind:'member',principalId:author,level:'comment'});
  expect((await ok(author,'GET',`/api/pages/${pageId}`)).permissions.level).toBe('comment');
 }
 const path=`/api/comments/page/${pageId}`;
 const read=()=>ok(owner,'GET',path);
 const activity=async()=>(await ok(owner,'GET','/api/activity?kind=comment-thread&limit=100')).items.filter((entry:any)=>entry.context.pageId===pageId);
 const snapshot=async()=>({comments:await read(),activity:await activity()});
 const records:{actor:string;method:string;path:string;input:any;result:any}[]=[];
 const commit=async(actor:string,method:string,route:string,input:any,action:string)=>{
  const result=await ok(actor,method,route,input),receipt=result.receipt;
  expect(receipt.operationKey).toBe(input.operationKey);
  expect(receipt.revisionId).toBe(result.value.revisionId);
  const comment=(await read()).comments.find((item:any)=>item.id===result.value.id);
  expect(comment).toMatchObject({authorMemberId:actor,revisionId:receipt.revisionId,updatedAt:receipt.committedAt});
  expect(receipt.entity).toEqual({kind:'comment-thread',id:comment.threadId,revisionId:result.value.revisionId});
  if(action==='comments.delete')expect(comment).toMatchObject({body:null,deletedAt:receipt.committedAt});
  else expect(comment).toMatchObject({body:input.body,deletedAt:null});
  const entries=(await activity()).filter((entry:any)=>entry.operationKey===input.operationKey);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({id:receipt.activityId,action,actor:{id:actor},target:{kind:'comment-thread',id:comment.threadId},occurredAt:receipt.committedAt,context:{pageId,threadId:comment.threadId,commentId:comment.id}});
  // Thread revisions remain durable evidence, but main exposes only page revisions as history links.
  expect(entries[0].context.revisionId).toBeUndefined();
  const stored=await env.DB.prepare('SELECT detail_json FROM activity_entries WHERE id=?').bind(receipt.activityId).first<{detail_json:string}>();
  expect(JSON.parse(stored!.detail_json)).toMatchObject({commentId:comment.id,revisionId:receipt.revisionId});
  records.push({actor,method,path:route,input,result});return comment;
 };
 const comments:any[]=[];
 for(const [index,author] of authors.entries())comments.push(await commit(author,'POST',path,{operationKey:createUlid(),...(index?{threadId:comments[0].threadId}:{}),body:[{text:`${index?'Morgan':'Alex'} checks the rota.`}]},'comments.create'));
 const order=comments.map(comment=>comment.id);
 for(const [index,comment] of comments.entries()){
  // Owners also lack authority to rewrite another member's words or tombstone them.
  for(const actor of [authors[1-index]!,owner])for(const change of [{body:[{text:'Cross-author replacement'}]},{delete:true}]){
   const before=await snapshot(),result=await request(actor,'PATCH',`/api/comments/${comment.id}`,{operationKey:createUlid(),expectedRevisionId:comment.revisionId,...change});
   expect(result.status).toBe(403);expect(result.data.code).toBe('FORBIDDEN');expect(await snapshot()).toEqual(before);
  }
  const edited=await commit(authors[index]!,'PATCH',`/api/comments/${comment.id}`,{operationKey:createUlid(),expectedRevisionId:comment.revisionId,body:[{text:`${index?'Morgan':'Alex'} confirms the next shift.`}]},'comments.edit');
  expect(Date.parse(edited.updatedAt)).toBeGreaterThan(Date.parse(edited.createdAt));comments[index]=edited;
 }
 const retained=await snapshot();
 for(const record of records.filter(record=>record.method==='PATCH')){
  expect(await ok(record.actor,record.method,record.path,record.input)).toEqual(record.result);
  expect(await snapshot()).toEqual(retained);
 }
 for(const [index,comment] of comments.entries())await commit(authors[index]!,'PATCH',`/api/comments/${comment.id}`,{operationKey:createUlid(),expectedRevisionId:comment.revisionId,delete:true},'comments.delete');
 const deleted=await snapshot();
 expect(deleted.comments.comments.map((comment:any)=>comment.id)).toEqual(order);
 expect(deleted.comments.threads).toHaveLength(1);
 expect(deleted.activity).toHaveLength(6);
 for(const comment of deleted.comments.comments){expect(comment.body).toBeNull();expect(comment.deletedAt).toBeTruthy();}
 for(const record of records){
  expect(await ok(record.actor,record.method,record.path,record.input)).toEqual(record.result);
  expect(await snapshot()).toEqual(deleted);
 }
 for(const author of authors)expect(await ok(author,'GET',path)).toEqual(deleted.comments);
 console.log('PROBE COMM-002 HTTP: two comment-level members and owner use native sessions -> own edits/deletes 200; eight cross-author mutations 403 with unchanged comments/activity; exact receipts replay without resurrection or duplicate activity');
}
const block=(id:string,text:string)=>({id,blockType:'paragraph',content:{text:[{text,marks:['bold'],colour:'blue'}]},treePosition:id});
/** Real session/API journey shared with the existing human-verification registration. */
async function pageStatusHttpJourney() {
 const { workspaceId } = await seedWorkspace();
 const owner = (await seedMember(workspaceId, { role: 'owner', email: 'owner@status.test', displayName: 'Status owner' })).memberId;
 const editor = (await seedMember(workspaceId, { role: 'member', email: 'editor@status.test', displayName: 'Status editor' })).memberId;
 const viewer = (await seedMember(workspaceId, { role: 'member', email: 'viewer@status.test', displayName: 'Status viewer' })).memberId;
 const { containerId } = await seedContainer(workspaceId, { visibility: 'private', ownerMemberId: owner });
 for (const [principalId, level] of [[owner, 'full'], [editor, 'edit'], [viewer, 'view']] as const) {
  await seedContainerGrant(containerId, { principalKind: 'member', principalId, level });
 }
 const native = createApi(), origin = new URL(String(env.APP_URL)).origin;
 const cookies = new Map(await Promise.all([owner, editor, viewer].map(async id => [id, await sessionFor(id)] as const)));
 const request = async (actor: string, method: string, route: string, body?: unknown) => {
  const response = await native.request(origin + '/api' + route, { method, headers: { cookie: cookies.get(actor)!, origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: response.status, data: await response.json<any>() };
 };
 const ok = async (actor: string, method: string, route: string, body?: unknown) => {
  const response = await request(actor, method, route, body);
  expect(response.status, JSON.stringify(response.data)).toBe(200);
  return response.data;
 };
 const mutate = (route: string, data: Record<string, unknown>) => ok(owner, 'POST', route, { operationKey: createUlid(), ...data });
 for (const [key, label, requiresVerification] of [['draft', 'Draft', false], ['progress', 'In progress', false], ['verified', 'Verified', true]] as const) {
  await mutate('/status', { key, label, color: '#228855', requiresVerification });
 }
 const create = async (title: string, text: string) => (await mutate('/pages', { containerId, title, blocks: [block(createUlid(), text)] })).value.pageId as string;
 const target = await create('Statusneedle handover', 'Preserve this rich-text body across every status change.');
 const initial = await ok(editor, 'GET', `/pages/${target}`);
 expect(initial.permissions.level).toBe('edit');
 expect(initial.properties.statusKey).toBeNull();
 const references: { id: string; status: string }[] = [];
 for (const [status, text] of [['draft', 'Preliminary service checklist'], ['progress', 'Active escalation guide']]) {
  const id = await create('Statusneedle ' + status, text!);
  await mutate(`/status/page/${id}`, { expectedRevisionId: (await ok(owner, 'GET', `/pages/${id}`)).page.revisionId, statusKey: status });
  references.push({ id, status: status! });
 }
 const definitions = references.map(item => ({ container: containerId, status: item.status, orderBy: 'title', limit: 20 }));
 const index = (await mutate('/pages', { containerId, title: 'Retained status index', blocks: definitions.map((definition, i) => ({ id: createUlid(), blockType: 'content-query', treePosition: String(i), content: { definition } })) })).value.pageId;
 const activity = async () => (await ok(editor, 'GET', '/activity?action=pages.status&limit=100')).items.filter((item: any) => item.target.id === target);
 const receipts: any[] = [];
 for (const statusKey of ['draft', 'progress', null]) {
  const before = await ok(editor, 'GET', `/pages/${target}`);
  const submitted = { operationKey: createUlid(), expectedRevisionId: before.page.revisionId, statusKey };
  const saved = await ok(editor, 'POST', `/status/page/${target}`, submitted);
  receipts.push(saved.receipt);
  expect(await ok(editor, 'POST', `/status/page/${target}`, submitted)).toEqual(saved);
  const after = await ok(editor, 'GET', `/pages/${target}`);
  expect(after.page.revisionId).toBe(saved.value.revisionId);
  expect(after.properties.statusKey).toBe(statusKey);
  expect(after.blocks).toEqual(initial.blocks);
  const entries = await activity();
  expect(entries).toHaveLength(receipts.length);
  for (const receipt of receipts) {
   expect(entries.filter((item: any) => item.operationKey === receipt.operationKey)).toEqual([expect.objectContaining({ id: receipt.activityId, actor: expect.objectContaining({ id: editor }), target: { kind: 'page', id: target }, occurredAt: receipt.committedAt })]);
  }
  const retained = (await ok(editor, 'GET', `/pages/${index}`)).blocks;
  expect(retained.map((item: any) => item.content.definition)).toEqual(definitions);
  for (const [i, reference] of references.entries()) {
   const expected = [reference.id, ...(statusKey === reference.status ? [target] : [])].sort();
   const search = await ok(editor, 'GET', '/search?' + new URLSearchParams({ q: 'Statusneedle', kind: 'page', status: reference.status }));
   expect(search.items.map((item: any) => item.id).sort()).toEqual(expected);
   const query = await ok(editor, 'POST', `/pages/${index}/query`, retained[i].content.definition);
   expect(query.items.map((item: any) => item.id).sort()).toEqual(expected);
  }
  const stale = await request(editor, 'POST', `/status/page/${target}`, { ...submitted, operationKey: createUlid() });
  expect(stale.status).toBe(409);
  for (const forbidden of ['draft', 'progress', null]) {
   expect((await request(viewer, 'POST', `/status/page/${target}`, { operationKey: createUlid(), expectedRevisionId: after.page.revisionId, statusKey: forbidden })).status).toBe(404);
  }
  expect((await ok(editor, 'GET', `/pages/${target}`)).properties.statusKey).toBe(statusKey);
  expect((await ok(editor, 'GET', `/pages/${target}`)).page.revisionId).toBe(after.page.revisionId);
  expect(await activity()).toEqual(entries);
 }
 const before = await ok(editor, 'GET', `/pages/${target}`);
 const attestation = await request(editor, 'POST', `/status/page/${target}`, { operationKey: createUlid(), expectedRevisionId: before.page.revisionId, statusKey: 'verified' });
 expect(attestation.status).toBe(409);
 expect(attestation.data.code).toBe('EXACT_REVISION_REQUIRED');
 expect((await ok(editor, 'GET', `/pages/${target}`)).page.revisionId).toBe(before.page.revisionId);
 expect((await ok(editor, 'GET', `/pages/${target}`)).properties.statusKey).toBeNull();
 expect(await activity()).toHaveLength(3);
}

it.for([
{name:"content durable HTTP block saves preserve rich text, actor-bound replay and concurrent CAS",run:async()=>{
 await runContentCases([
{name:"content durable HTTP round trips rich text, enforces CAS, deduplicates actor-bound operations and rejects missing sessions",run:async()=>{const f=await fixture(),id1=createUlid(),id2=createUlid(),op=createUlid();const created=await f.request('POST','/api/pages',{operationKey:op,containerId:f.containerId,title:'Notes',blocks:[block(id1,'First'),block(id2,'Second')]});expect(created.status,JSON.stringify(created.data)).toBe(200);const id=created.data.value.pageId;const read=await f.request('GET',`/api/pages/${id}`);expect(read.data.blocks[0].content.text[0].marks).toEqual(['bold']);const input={operationKey:createUlid(),expectedRevisionId:read.data.blocks.find((b:any)=>b.id===id1).revisionId,content:{text:[{text:'Changed'}]}};const saved=await f.request('PATCH',`/api/pages/${id}/blocks/${id1}`,input);expect(saved.status,JSON.stringify(saved.data)).toBe(200);expect((await f.request('PATCH',`/api/pages/${id}/blocks/${id1}`,input)).data).toEqual(saved.data);expect((await f.request('PATCH',`/api/pages/${id}/blocks/${id1}`,{...input,content:{text:[{text:'different'}]}})).status).toBe(409);expect((await f.request('PATCH',`/api/pages/${id}/blocks/${id1}`,{...input,operationKey:createUlid()})).status).toBe(409);expect((await f.request('GET',`/api/pages/${id}`,undefined,'missing')).status).toBe(401);const revisions=await f.request('GET',`/api/revisions/${id}`);expect(revisions.data.items).toHaveLength(2);}},
{name:"content durable HTTP concurrent different blocks both persist; same block has exactly one winner",run:async()=>{const f=await fixture(),one=createUlid(),two=createUlid();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Concurrency',blocks:[block(one,'a'),block(two,'b')]});const id=c.data.value.pageId,r=await f.request('GET',`/api/pages/${id}`);const writes=await Promise.all(r.data.blocks.map((b:any,i:number)=>f.request('PATCH',`/api/pages/${id}/blocks/${b.id}`,{operationKey:createUlid(),expectedRevisionId:b.revisionId,content:{text:[{text:`new${i}`}]}},i?f.b:f.a)));expect(writes.map(x=>x.status),JSON.stringify(writes)).toEqual([200,200]);const after=await f.request('GET',`/api/pages/${id}`);expect(after.data.blocks.map((b:any)=>b.content.text[0].text)).toEqual(['new0','new1']);const revision=after.data.blocks[0].revisionId;const same=await Promise.all([f.a,f.b].map((actor,i)=>f.request('PATCH',`/api/pages/${id}/blocks/${after.data.blocks[0].id}`,{operationKey:createUlid(),expectedRevisionId:revision,content:{text:[{text:`race${i}`}]}},actor)));expect(same.map(r=>r.status).sort()).toEqual([200,409]);}}
 ]);
}},
{name:"content publication, files, restoration and safety revision restoration preserves identity, history and surviving comment anchors",run:async()=>{
 await runContentCases([
{name:"content publication, files, restoration and safety restoration preserves page identity/history and trash reads are denied until explicit restore",run:async()=>{const f=await fixture();const b=createUlid(),created=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Original',blocks:[block(b,'original')]});const id=created.data.value.pageId;const updated=await f.request('PATCH',`/api/pages/${id}`,{operationKey:createUlid(),expectedRevisionId:created.data.value.revisionId,properties:{title:'Later'}});expect(updated.status).toBe(200);const restore=await f.request('POST',`/api/revisions/${id}/${created.data.value.revisionId}/restore`,{operationKey:createUlid(),expectedRevisionId:updated.data.value.revisionId});expect(restore.status,JSON.stringify(restore.data)).toBe(200);expect((await f.request('GET',`/api/pages/${id}`)).data.page.title).toBe('Original');expect((await f.request('GET',`/api/revisions/${id}`)).data.items).toHaveLength(3);expect((await f.request('POST',`/api/archive/${id}`,{operationKey:createUlid(),expectedRevisionId:restore.data.value.revisionId,action:'trash'})).status).toBe(200);expect((await f.request('GET',`/api/pages/${id}`)).status).toBe(404);expect((await f.request('GET',`/api/revisions/${id}`)).status).toBe(404);expect((await f.request('POST',`/api/archive/${id}`,{operationKey:createUlid(),expectedRevisionId:restore.data.value.revisionId,action:'restore'})).status).toBe(200);expect((await f.request('GET',`/api/pages/${id}`)).data.page.id).toBe(id);}},
{name:"restores unchanged anchored text and orphans only anchors absent from the restored body",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 const f=await fixture(),b=paragraph(),p=await page(f,[b]);const thread=await f.request('POST',`/api/comments/page/${p.pageId}`,{operationKey:createUlid(),kind:'inline',blockId:b.id,anchorRevisionId:p.revisionId,anchor:{anchorId:createUlid(),quote:'unchanged'},body:[{text:'Review'}]});expect(thread.status,JSON.stringify(thread.data)).toBe(200);
 const changed=await f.request('PATCH',`/api/pages/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,properties:{title:'Title only'}});
 const restore=await f.request('POST',`/api/revisions/${p.pageId}/${p.revisionId}/restore`,{operationKey:createUlid(),expectedRevisionId:changed.data.value.revisionId});expect(restore.status,JSON.stringify(restore.data)).toBe(200);
 const row=await env.DB.prepare('SELECT block_id,orphaned FROM comment_threads WHERE page_id=?').bind(p.pageId).first();expect(row).toEqual({block_id:b.id,orphaned:0});
}}
 ]);
}},
{name:"move requires the exact access preview, moves descendants, and duplicates omit history and comments",run:async()=>{const f=await fixture();const a=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Parent'}),id=a.data.value.pageId;const child=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,parentPageId:id,title:'Child'});const target=await f.request('POST','/api/containers',{operationKey:createUlid(),name:'Private',visibility:'private'}),destination={containerId:target.data.value.id,parentPageId:null};const preview=await f.request('POST',`/api/pages/${id}/move-preview`,destination);expect(preview.status,JSON.stringify(preview.data)).toBe(200);expect(preview.data.changes.some((c:any)=>c.memberId===f.b&&c.after===null)).toBe(true);expect((await f.request('POST',`/api/pages/${id}/move`,{operationKey:createUlid(),expectedRevisionId:a.data.value.revisionId,...destination,treePosition:'1',accessPreviewHash:'wrong'})).status).toBe(409);const moved=await f.request('POST',`/api/pages/${id}/move`,{operationKey:createUlid(),expectedRevisionId:a.data.value.revisionId,...destination,treePosition:'1',accessPreviewHash:preview.data.accessPreviewHash});expect(moved.status,JSON.stringify(moved.data)).toBe(200);expect((await f.request('GET',`/api/pages/${child.data.value.pageId}`)).data.page.containerId).toBe(destination.containerId);expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);const duplicate=await f.request('POST',`/api/pages/${id}/duplicate`,{operationKey:createUlid(),containerId:f.containerId,includeChildren:true});expect(duplicate.status,JSON.stringify(duplicate.data)).toBe(200);expect(duplicate.data.value.pageId).not.toBe(id);expect((await f.request('GET',`/api/revisions/${duplicate.data.value.pageId}`)).data.items).toHaveLength(1);expect((await f.request('GET',`/api/comments/page/${duplicate.data.value.pageId}`)).data.threads).toEqual([]);}},
{name:"permanent deletion removes body/history/comment/grounding content and keeps a content-free tombstone",run:async()=>{const f=await fixture();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Erase secret',blocks:[block(createUlid(),'Body to erase')]});const id=c.data.value.pageId;await f.request('POST',`/api/comments/page/${id}`,{operationKey:createUlid(),body:[{text:'Comment to erase'}]});expect((await f.request('POST',`/api/archive/${id}`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,action:'trash'})).status).toBe(200);// Permanent deletion is a Base step-up action: the real API with a session that just confirmed its mailbox.
const origin=new URL(String(env.APP_URL)).origin,cookie=await sessionFor(f.a,{freshProof:true});const destroy=async(body:unknown)=>{const r=await createApi().request(`${origin}/api/archive/${id}/permanent-delete`,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(body)},env);return {status:r.status,data:await r.json() as any};};expect((await destroy({operationKey:createUlid(),confirmedPageIds:[]})).status).toBe(409);const erased=await destroy({operationKey:createUlid(),confirmedPageIds:[id]});expect(erased.status,JSON.stringify(erased.data)).toBe(200);expect((await f.request('GET',`/api/pages/${id}`)).status).toBe(404);expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM page_blocks WHERE page_id=?').bind(id).first<{n:number}>())!.n).toBe(0);expect((await env.DB.prepare('SELECT body_json FROM page_revisions WHERE page_id=?').bind(id).first<{body_json:string}>())!.body_json).toBe('[]');expect(await env.DB.prepare('SELECT page_id FROM content_tombstones WHERE page_id=?').bind(id).first()).not.toBeNull();}},
{name:"identical saves do not create revisions or activity and labelled versions become immutable tombstones",run:async()=>{const f=await fixture(),b=createUlid();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'History',blocks:[block(b,'same')]});const id=c.data.value.pageId,doc=await f.request('GET',`/api/pages/${id}`),before=await env.DB.prepare('SELECT COUNT(*) AS n FROM activity_entries WHERE target_id=?').bind(id).first<{n:number}>();const unchanged=await f.request('PATCH',`/api/pages/${id}/blocks/${b}`,{operationKey:createUlid(),expectedRevisionId:doc.data.blocks[0].revisionId,content:doc.data.blocks[0].content});expect(unchanged.status,JSON.stringify(unchanged.data)).toBe(200);expect(unchanged.data.receipt.unchanged).toBe(true);expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM activity_entries WHERE target_id=?').bind(id).first<{n:number}>())!.n).toBe(before!.n);await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.version.v1':'labelled'}),now).run();const p1=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,label:'First publish'});const p2=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:p1.data.value.revisionId,label:'Second publish'});expect(p2.status).toBe(200);const history=await f.request('GET',`/api/revisions/${id}`);expect(history.data.items[0].ordinal).toBe(2);expect((await f.request('DELETE',`/api/revisions/${id}/${p2.data.value.revisionId}`,{operationKey:createUlid()})).status).toBe(409);const deletionInput={operationKey:createUlid()};
const snapshots=await Promise.all(history.data.items.map(async(item:any)=>({id:item.id,data:(await f.request('GET',`/api/revisions/${id}/${item.id}`)).data})));
const documentBefore=(await f.request('GET',`/api/pages/${id}`)).data;
const deletion=await f.request('DELETE',`/api/revisions/${id}/${p1.data.value.revisionId}`,deletionInput);expect(deletion.status,JSON.stringify(deletion.data)).toBe(200);
const tombstone=await f.request('GET',`/api/revisions/${id}/${p1.data.value.revisionId}`);expect(tombstone.data.deleted).toBe(true);expect(tombstone.data.blocks).toBeUndefined();expect(tombstone.data.properties).toBeUndefined();
const after=(await f.request('GET',`/api/revisions/${id}`)).data.items;
expect(after.map((item:any)=>item.id)).toEqual(history.data.items.map((item:any)=>item.id));
const removed=after.find((item:any)=>item.id===p1.data.value.revisionId);
expect(removed).toMatchObject({ordinal:1,label:null,deletedByMemberId:f.a,deletedByDisplayName:f.a});
expect(Number.isFinite(Date.parse(removed.deletedAt))).toBe(true);
for(const item of history.data.items.filter((item:any)=>item.id!==removed.id)){
 expect(after.find((kept:any)=>kept.id===item.id)).toEqual(item);
 expect((await f.request('GET',`/api/revisions/${id}/${item.id}`)).data).toEqual(snapshots.find(saved=>saved.id===item.id)!.data);
}
expect((await f.request('GET',`/api/pages/${id}`)).data).toEqual(documentBefore);
expect(await env.DB.prepare('SELECT body_json,properties_json,content_hash,author_member_id FROM page_revisions WHERE id=?').bind(removed.id).first()).toEqual({body_json:'[]',properties_json:'{}',content_hash:'',author_member_id:null});
expect((await f.request('DELETE',`/api/revisions/${id}/${removed.id}`,deletionInput)).data).toEqual(deletion.data);
expect((await f.request('GET',`/api/revisions/${id}`)).data.items).toEqual(after);
const activities=(await env.DB.prepare('SELECT actor_member_id,occurred_at FROM activity_entries WHERE operation_key=?').bind(deletionInput.operationKey).all()).results;
expect(activities).toEqual([{actor_member_id:f.a,occurred_at:removed.deletedAt}]);}},
{name:"archive restoration preserves draft trees, refuses cycles and requires relocation authority",run:async()=>{
 await runContentCases([
{name:"restores archived descendants together and preserves draft privacy through archive",run:async()=>{const f=await fixture();await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.lifecycle.v1':'draft-then-publish'}),now).run();const root=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Private parent'}),id=root.data.value.pageId;const child=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,parentPageId:id,title:'Private child'});expect(child.status).toBe(200);expect((await f.request('POST',`/api/archive/${id}`,{operationKey:createUlid(),expectedRevisionId:root.data.value.revisionId,action:'archive'})).status).toBe(200);expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);const restore=await f.request('POST',`/api/archive/${id}`,{operationKey:createUlid(),expectedRevisionId:root.data.value.revisionId,action:'restore'});expect(restore.status,JSON.stringify(restore.data)).toBe(200);expect((await f.request('GET',`/api/pages/${child.data.value.pageId}`)).data.page.lifecycle).toBe('draft');}},
{name:"archive restore rejects self/descendant parents while restoring a valid tree",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 const f=await fixture(),p=await page(f);const child=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,parentPageId:p.pageId,title:'Child'});expect(child.status).toBe(200);
 expect((await f.request('POST',`/api/archive/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,action:'archive'})).status).toBe(200);
 for(const parentPageId of [p.pageId,child.data.value.pageId]) expect((await f.request('POST',`/api/archive/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,action:'restore',parentPageId})).data.code).toBe('TREE_CYCLE');
 expect((await f.request('POST',`/api/archive/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,action:'restore',parentPageId:null})).status).toBe(200);
 expect((await f.request('GET',`/api/pages/${child.data.value.pageId}`)).data.parentPageId).toBe(p.pageId);
}},
{name:"restoring an archived page somewhere else needs the authority to change who can read it",run:async()=>{const {SELF}=await import('cloudflare:test');const {workspaceId}=await seedWorkspace();
 const [owner,editor,colleague]=await Promise.all(['owner','editor','colleague'].map(async name=>(await seedMember(workspaceId,{role:name==='owner'?'owner':'member',email:`${name}@restore.test`,displayName:name})).memberId));
 const closed=(await seedContainer(workspaceId,{ownerMemberId:owner!,visibility:'private'})).containerId,open=(await seedContainer(workspaceId,{ownerMemberId:owner!,visibility:'private'})).containerId;
 for(const [containerId,principalId,level] of [[closed,owner,'full'],[closed,editor,'edit'],[open,owner,'full'],[open,editor,'edit'],[open,colleague,'view']] as const)await seedContainerGrant(containerId,{principalKind:'member',principalId:principalId!,level});
 const cookies:Record<string,string>={owner:await sessionFor(owner!),editor:await sessionFor(editor!),colleague:await sessionFor(colleague!)};
 const call=async(method:string,path:string,who:string,body?:unknown)=>{const r=await SELF.fetch(`http://localhost/api${path}`,{method,headers:{cookie:cookies[who]!,origin:'http://localhost',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const text=await r.text();return {status:r.status,text,data:text?JSON.parse(text):null};};
 const pageId=(await call('POST','/pages','owner',{operationKey:createUlid(),containerId:closed,title:'Closed salary review'})).data.value.pageId,revision=async()=>(await env.DB.prepare('SELECT revision_id FROM pages WHERE id=?').bind(pageId).first<string>('revision_id'))!;
 expect((await call('POST',`/archive/${pageId}`,'editor',{operationKey:createUlid(),expectedRevisionId:await revision(),action:'archive'})).status).toBe(200);
 const relocated=await call('POST',`/archive/${pageId}`,'editor',{operationKey:createUlid(),expectedRevisionId:await revision(),action:'restore',containerId:open});expect(relocated.status,relocated.text).toBe(404);expect(await env.DB.prepare('SELECT archived_at FROM pages WHERE id=?').bind(pageId).first<string>('archived_at')).not.toBeNull();
 expect((await call('GET',`/pages/${pageId}`,'colleague')).status).toBe(404);
 const shared=await call('POST',`/archive/${pageId}`,'owner',{operationKey:createUlid(),expectedRevisionId:await revision(),action:'restore',containerId:open});expect(shared.status,shared.text).toBe(200);
 expect((await call('GET',`/pages/${pageId}`,'colleague')).status).toBe(200);
}}
 ]);
}},
{name:"suggestions stay pinned to their base and accepted edits never issue human verification",run:async()=>{const f=await fixture(),bid=createUlid();const p=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Suggestion',blocks:[block(bid,'Before')]}),id=p.data.value.pageId;const suggest=await f.request('POST',`/api/suggestions/page/${id}`,{operationKey:createUlid(),expectedRevisionId:p.data.value.revisionId,blocks:[block(bid,'Proposed')]});expect(suggest.status).toBe(200);const update=await f.request('PATCH',`/api/pages/${id}`,{operationKey:createUlid(),expectedRevisionId:p.data.value.revisionId,properties:{title:'New revision'}});expect((await f.request('POST',`/api/suggestions/${suggest.data.value.id}/decide`,{operationKey:createUlid(),accept:true})).status).toBe(409);const current=await f.request('POST',`/api/suggestions/page/${id}`,{operationKey:createUlid(),expectedRevisionId:update.data.value.revisionId,blocks:[block(bid,'Accepted')]});expect((await f.request('POST',`/api/suggestions/${current.data.value.id}/decide`,{operationKey:createUlid(),accept:true})).status).toBe(200);expect((await f.request('GET',`/api/pages/${id}`)).data.blocks[0].content.text[0].text).toBe('Accepted');expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM page_verifications WHERE page_id=?').bind(id).first<{n:number}>())!.n).toBe(0);}},
{name:"duplicating a page with attachments respects the deployment attachment storage limit",run:async()=>{const f=await fixture();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Attachment source'}),pageId=c.data.value.pageId;const upload=async(name:string)=>{const form=new FormData();form.set('operationKey',createUlid());form.set('pageId',pageId);form.set('file',new File(['synthetic-slate-attachment-bytes'],name,{type:'text/plain'}));return f.app.request('https://local.test/api/media',{method:'POST',headers:{'x-test-actor':f.a},body:form},env);};const uploaded=await upload('brief.txt');expect(uploaded.status,await uploaded.clone().text()).toBe(200);const file=(await uploaded.json<any>()).value;const write=await f.request('PUT',`/api/pages/${pageId}/blocks`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,blocks:[{id:createUlid(),blockType:'media',treePosition:'1',content:{kind:'file',source:{url:file.url,fileId:file.id,name:'brief.txt'},caption:'',alt:''}}]});expect(write.status,JSON.stringify(write.data)).toBe(200);
 // Other retained attachments leave less room than one more copy of this file.
 await env.DB.prepare("INSERT INTO files(id,workspace_id,page_id,storage_key,original_name,content_type,size_bytes,created_at) VALUES(?,?,?,?,'retained.bin','application/zip',(SELECT ?-COALESCE(SUM(size_bytes),0)-? FROM files WHERE deleted_at IS NULL),?)").bind(createUlid(),f.w,pageId,`retained/${createUlid()}`,contentLimits.attachmentStorageBytesPerDeployment,file.sizeBytes-1,now).run();
 expect((await upload('another.txt')).status).toBe(429);const before=await env.DB.prepare('SELECT count(*) AS n FROM files').first<number>('n');
 const duplicated=await f.request('POST',`/api/pages/${pageId}/duplicate`,{operationKey:createUlid(),containerId:f.containerId});expect(duplicated.status,JSON.stringify(duplicated.data)).toBe(429);expect(duplicated.data.code).toBe('STORAGE_LIMIT');expect(await env.DB.prepare('SELECT count(*) AS n FROM files').first<number>('n')).toBe(before);
 expect((await env.FILES.list({prefix:`pages/${f.w}/`})).objects).toHaveLength(1);
}},
{name:"content durable HTTP draft publication keeps working content private through publish, discard and scheduling",run:async()=>{
 await runContentCases([
{name:"content durable HTTP draft privacy and published snapshot protect working content from readers",run:async()=>{const f=await fixture();await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.lifecycle.v1':'draft-then-publish'}),now).run();const listedBefore=(await f.request('GET','/api/pages',undefined,f.b)).data.items;const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Private draft',blocks:[block(createUlid(),'private')]});const id=c.data.value.pageId;expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);expect((await f.request('GET','/api/pages',undefined,f.b)).data.items).toEqual(listedBefore);const pub=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId});expect(pub.status,JSON.stringify(pub.data)).toBe(200);expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(200);}},
{name:"scheduled publication executes durably and cancelled schedules publish nothing",run:async()=>{const f=await fixture();await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.lifecycle.v1':'draft-then-publish'}),now).run();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Scheduled'}),id=c.data.value.pageId;const future=new Date(Date.now()+3600000).toISOString();const scheduled=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,publishAt:future});expect(scheduled.status).toBe(200);expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);const {runContentJobs}=await import('../../../src/core/features/lifecycle/jobs');await runContentJobs(env,new Date(Date.now()+7200000).toISOString());expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).data.page.lifecycle).toBe('live');expect((await env.DB.prepare('SELECT state FROM content_schedules WHERE page_id=?').bind(id).first<{state:string}>())!.state).toBe('published');const doc=await f.request('GET',`/api/pages/${id}`);const newSchedule=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:doc.data.page.revisionId,publishAt:future});expect(newSchedule.status).toBe(200);const cancel=await f.request('POST',`/api/pages/${id}/cancel-schedule`,{operationKey:createUlid(),expectedRevisionId:newSchedule.data.value.revisionId});expect(cancel.status,JSON.stringify(cancel.data)).toBe(200);await runContentJobs(env,new Date(Date.now()+7200000).toISOString());expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);await lifecycleJourney(await fixture());}},
{name:"read-only members receive the published title and body while editors retain unpublished work",run:async()=>{
 const f=await fixture();
 await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.lifecycle.v1':'draft-then-publish'}),now).run();
 await env.DB.prepare("UPDATE container_grants SET level='view' WHERE container_id=? AND principal_kind='workspace'").bind(f.containerId).run();
 const bid=createUlid(),p=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Published title',blocks:[block(bid,'Published body')]}),id=p.data.value.pageId;
 const publish=async(revisionId:string)=>{const result=await f.request('POST',`/api/pages/${id}/publish`,{operationKey:createUlid(),expectedRevisionId:revisionId});expect(result.status,JSON.stringify(result.data)).toBe(200);return result;};
 const published=await publish(p.data.value.revisionId);
 const update=await f.request('PATCH',`/api/pages/${id}`,{operationKey:createUlid(),expectedRevisionId:published.data.value.revisionId,properties:{title:'Private working title'}});
 expect(update.status).toBe(200);
 let current=(await f.request('GET',`/api/pages/${id}`)).data;
 const body=await f.request('PATCH',`/api/pages/${id}/blocks/${bid}`,{operationKey:createUlid(),expectedRevisionId:current.blocks[0].revisionId,content:{text:[{text:'Private working body'}]}});
 expect(body.status,JSON.stringify(body.data)).toBe(200);
 const view=await f.request('GET',`/api/pages/${id}`,undefined,f.b);
 expect(view.data.page.title).toBe('Published title');
 expect(view.data.blocks[0].content.text[0].text).toBe('Published body');
 expect((await f.request('GET','/api/pages',undefined,f.b)).data.items.find((page:{id:string})=>page.id===id)?.title).toBe('Published title');
 expect((await f.request('GET',`/api/revisions/${id}/${update.data.value.revisionId}`,undefined,f.b)).status).toBe(404);
 current=(await f.request('GET',`/api/pages/${id}`)).data;
 expect(current.page.title).toBe('Private working title');expect(current.blocks[0].content.text[0].text).toBe('Private working body');expect(current.page.lifecycle).toBe('live-with-unpublished-changes');
 const republished=await publish(current.page.revisionId);
 const reader=(await f.request('GET',`/api/pages/${id}`,undefined,f.b)).data;
 expect(reader.page.title).toBe('Private working title');expect(reader.blocks[0].content.text[0].text).toBe('Private working body');
 const later=await f.request('PATCH',`/api/pages/${id}`,{operationKey:createUlid(),expectedRevisionId:republished.data.value.revisionId,properties:{title:'Discarded title'}});expect(later.status).toBe(200);
 current=(await f.request('GET',`/api/pages/${id}`)).data;
 const laterBody=await f.request('PATCH',`/api/pages/${id}/blocks/${bid}`,{operationKey:createUlid(),expectedRevisionId:current.blocks[0].revisionId,content:{text:[{text:'Discarded body'}]}});expect(laterBody.status).toBe(200);
 current=(await f.request('GET',`/api/pages/${id}`)).data;
 const history=(await f.request('GET',`/api/revisions/${id}`)).data.items as {id:string;deletedAt:string|null}[];
 const snapshots=new Map<string,any>();
 for(const version of history){const snapshot=await f.request('GET',`/api/revisions/${id}/${version.id}`);expect(snapshot.status).toBe(200);snapshots.set(version.id,snapshot.data);}
 const input={operationKey:createUlid(),expectedRevisionId:current.page.revisionId};
 expect((await f.request('POST',`/api/pages/${id}/discard-changes`,input,f.b)).status).toBe(404);
 expect((await f.request('GET',`/api/pages/${id}`)).data.workingRevisionId).toBe(current.workingRevisionId);
 expect((await f.request('GET',`/api/revisions/${id}`)).data.items).toEqual(history);
 const discarded=await f.request('POST',`/api/pages/${id}/discard-changes`,input);expect(discarded.status,JSON.stringify(discarded.data)).toBe(200);
 const restored=await f.request('GET',`/api/pages/${id}`);
 expect(restored.data.workingRevisionId).toBe(restored.data.publishedRevisionId);expect(restored.data.publishedRevisionId).toBe(current.publishedRevisionId);expect(restored.data.page.lifecycle).toBe('live');
 expect(restored.data.page.title).toBe('Private working title');expect(restored.data.blocks[0].content.text[0].text).toBe('Private working body');
 const retained=(await f.request('GET',`/api/revisions/${id}`)).data.items as typeof history;
 for(const version of history){
  expect(retained.find(item=>item.id===version.id)).toEqual(version);
  const snapshot=await f.request('GET',`/api/revisions/${id}/${version.id}`);expect(snapshot.status).toBe(200);expect(snapshot.data.deleted).not.toBe(true);
  expect(snapshot.data.blocks).toEqual(snapshots.get(version.id).blocks);expect(snapshot.data.properties).toEqual(snapshots.get(version.id).properties);
 }
 const afterReplay=await f.request('POST',`/api/pages/${id}/discard-changes`,input);expect(afterReplay.status).toBe(200);expect(afterReplay.data).toEqual(discarded.data);
 expect((await f.request('GET',`/api/revisions/${id}`)).data.items).toEqual(retained);
}},
{name:"unpublished revision stays invisible after discard and a subsequent publication",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 const f=await fixture();await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)').bind(f.w,JSON.stringify({'page.lifecycle.v1':'draft-then-publish'}),f.ctx.now).run();await env.DB.prepare("UPDATE container_grants SET level='view' WHERE container_id=? AND principal_kind='workspace'").bind(f.containerId).run();
 const p=await page(f,[paragraph()]);const pub=await f.request('POST',`/api/pages/${p.pageId}/publish`,{operationKey:createUlid(),expectedRevisionId:p.revisionId});const draft=await f.request('PATCH',`/api/pages/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:pub.data.value.revisionId,properties:{title:'Secret'}});const secret=draft.data.value.revisionId;
 expect((await f.request('GET',`/api/revisions/${p.pageId}/${secret}`,undefined,f.b)).status).toBe(404);
 const discard=await f.request('POST',`/api/pages/${p.pageId}/discard-changes`,{operationKey:createUlid(),expectedRevisionId:secret});expect(discard.status).toBe(200);
 const pub2=await f.request('POST',`/api/pages/${p.pageId}/publish`,{operationKey:createUlid(),expectedRevisionId:discard.data.value.revisionId});expect(pub2.status).toBe(200);
 expect((await f.request('GET',`/api/revisions/${p.pageId}/${secret}`,undefined,f.b)).status).toBe(404);
 expect((await f.request('GET',`/api/revisions/${p.pageId}/${pub.data.value.revisionId}`,undefined,f.b)).status).toBe(200);
 expect((await f.request('GET',`/api/revisions/${p.pageId}`,undefined,f.b)).data.items.map((x:any)=>x.id)).not.toContain(secret);
 expect((await f.request('GET',`/api/revisions/${p.pageId}/${secret}`)).status).toBe(200);
}}
 ]);
}},
{name:"native status vocabulary and page updates preserve access and attribution",run:async()=>{
 await statusVocabularyCase();
 await resetDeployment();
 await pageStatusHttpJourney();
}},
{name:"content durable HTTP exact human opens gate verification and stale or forged attestations are refused",run:async()=>{
 await runContentCases([
{name:"native comment authors edit/delete with durable tombstones and exactly-once activity",run:commentAuthorshipJourney},
{name:"content durable HTTP comments retain revisions; exact human opens gate verification; revocation blocks replay",run:async()=>{const f=await fixture();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Review'});const id=c.data.value.pageId;const comment=await f.request('POST',`/api/comments/page/${id}`,{operationKey:createUlid(),body:[{text:'Discuss'}]});expect(comment.status,JSON.stringify(comment.data)).toBe(200);const status=await f.request('POST','/api/status',{operationKey:createUlid(),key:'verified',label:'Verified',color:'#00aa00',requiresVerification:true});expect(status.status).toBe(200);const input={operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,statusKey:'verified',attestRevisionId:c.data.value.revisionId};expect((await f.request('POST',`/api/status/page/${id}`,input)).status).toBe(409);expect((await f.request('POST',`/api/pages/${id}/open`,{operationKey:createUlid(),revisionId:(await f.request('GET',`/api/pages/${id}`)).data.workingRevisionId})).status).toBe(200);expect((await f.request('POST',`/api/status/page/${id}`,input)).status).toBe(200);await env.DB.prepare('DELETE FROM container_grants WHERE container_id=? AND principal_kind=\'workspace\'').bind(f.containerId).run();expect((await f.request('GET',`/api/pages/${id}`,undefined,f.b)).status).toBe(404);}},
{name:"creation rejects verified status and exact opens reject the stale delivered revision",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 const f=await fixture();await f.request('POST','/api/status',{operationKey:createUlid(),key:'verified',label:'Verified',color:'#228855',requiresVerification:true});
 expect((await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Forge',properties:{statusKey:'verified'}})).data.code).toBe('STATUS_COMMAND_REQUIRED');
 const p=await page(f),delivered=await f.request('GET',`/api/pages/${p.pageId}`);const changed=await f.request('PATCH',`/api/pages/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,properties:{title:'New'}});
 expect((await f.request('POST',`/api/pages/${p.pageId}/open`,{operationKey:createUlid()})).data.code).toBe('EXACT_REVISION_REQUIRED');
 expect((await f.request('POST',`/api/pages/${p.pageId}/open`,{operationKey:createUlid(),revisionId:delivered.data.workingRevisionId})).data.code).toBe('STALE_REVISION');
 expect(await env.DB.prepare('SELECT 1 FROM content_page_opens WHERE page_id=?').bind(p.pageId).first()).toBeNull();
 const read=await f.request('GET',`/api/pages/${p.pageId}`);expect((await f.request('POST',`/api/pages/${p.pageId}/open`,{operationKey:createUlid(),revisionId:read.data.workingRevisionId})).status).toBe(200);
 const verified=await f.request('POST',`/api/status/page/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:changed.data.value.revisionId,statusKey:'verified',attestRevisionId:read.data.workingRevisionId});expect(verified.status,JSON.stringify(verified.data)).toBe(200);
 const duplicate=await f.request('POST',`/api/pages/${p.pageId}/duplicate`,{operationKey:createUlid(),containerId:f.containerId});expect(duplicate.status).toBe(200);expect((await f.request('GET',`/api/pages/${duplicate.data.value.pageId}`)).data.properties.statusKey).toBeNull();
}}
 ]);
}},
{name:"content publication, files, restoration and safety media exposure sanitizes uploads and serves only the allowed published attachments",run:async()=>{
 await runContentCases([
{name:"content publication, files, restoration and safety SVGs are sanitized, direct file requests download, scoped display is inline, and public veto is immediate",run:async()=>{const f=await fixture();const c=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Media'}),pageId=c.data.value.pageId;const form=new FormData();form.set('operationKey',createUlid());form.set('pageId',pageId);form.set('file',new File(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10" fill="red"/><image href="https://evil.invalid/leak"/></svg>'],'unsafe.svg',{type:'image/svg+xml'}));const upload=await f.app.request('https://local.test/api/media',{method:'POST',headers:{'x-test-actor':f.a},body:form},env);expect(upload.status,await upload.clone().text()).toBe(200);const file=(await upload.json<any>()).value;const mediaId=createUlid();const replace=await f.request('PUT',`/api/pages/${pageId}/blocks`,{operationKey:createUlid(),expectedRevisionId:c.data.value.revisionId,blocks:[{id:mediaId,blockType:'media',treePosition:'1',content:{kind:'image',source:{url:file.url,fileId:file.id,name:'unsafe.svg'},caption:'',alt:'Red rectangle'}}]});expect(replace.status,JSON.stringify(replace.data)).toBe(200);const direct=await f.app.request(`https://local.test/api/media/${file.id}`,{headers:{'x-test-actor':f.a}},env);expect(direct.headers.get('content-disposition')).toContain('attachment');const display=await f.app.request(`https://local.test/api/media/${file.id}?display=${mediaId}`,{headers:{'x-test-actor':f.a}},env);expect(display.headers.get('content-disposition')).toContain('inline');const svg=await display.text();expect(svg).not.toMatch(/script|onload|evil/);expect(svg).toContain('rect');const pub=await f.request('POST',`/api/publishing/${pageId}`,{operationKey:createUlid(),expectedRevisionId:replace.data.value.revisionId,host:'local.test',slug:`media-${pageId}`});expect(pub.status,JSON.stringify(pub.data)).toBe(200);const anonymous=await f.app.request(`https://local.test/p/media-${pageId}`,{},env);expect(anonymous.status).toBe(200);expect(anonymous.headers.get('x-robots-tag')).toBe('noindex,nofollow');expect(anonymous.headers.has('set-cookie')).toBe(false);
 expect((await f.request('GET', `/api/publishing/${pageId}`)).data.exposure.indexable).toBe(false);
 const initialDocument = await anonymous.text();
 expect(initialDocument).toContain('<meta name="robots" content="noindex,nofollow">');
 for (const indexable of [true, false]) {
   const changed = await f.request('POST', `/api/publishing/${pageId}`, {
     operationKey: createUlid(), expectedRevisionId: replace.data.value.revisionId,
     host: 'local.test', slug: `media-${pageId}`, indexable,
   });
   expect(changed.status, JSON.stringify(changed.data)).toBe(200);
   const first = await f.app.request(`https://local.test/p/media-${pageId}`, {}, env);
   expect(first.status).toBe(200);
   const robots = indexable ? 'index,follow' : 'noindex,nofollow';
   expect(first.headers.get('x-robots-tag')).toBe(robots);
   expect(await first.text()).toContain(`<meta name="robots" content="${robots}">`);
   expect((await f.request('GET', `/api/publishing/${pageId}`)).data.exposure.indexable).toBe(indexable);
 }
 await env.DB.prepare("UPDATE containers SET public_link_access='forbidden' WHERE id=?").bind(f.containerId).run();expect((await f.app.request(`https://local.test/p/media-${pageId}`,{},env)).status).toBe(404);}},
{name:"anonymous media rejects draft attachment but allows exact published attachment",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 const f=await fixture(),p=await page(f);const upload=async(name='private.txt', bytes='secret bytes')=>{const form=new FormData();form.set('operationKey',createUlid());form.set('pageId',p.pageId);form.set('file',new File([bytes],name,{type:'text/plain'}));const r=await f.app.request('https://local.test/api/media',{method:'POST',headers:{'x-test-actor':f.a},body:form},env);expect(r.status).toBe(200);return(await r.json<any>()).value;};
 const visible=await upload();const write=await f.request('PUT',`/api/pages/${p.pageId}/blocks`,{operationKey:createUlid(),expectedRevisionId:p.revisionId,blocks:[{id:createUlid(),blockType:'media',treePosition:'1',content:{kind:'file',source:{url:visible.url,fileId:visible.id,name:'private.txt'},caption:'',alt:''}}]});expect(write.status).toBe(200);
 const pub=await f.request('POST',`/api/publishing/${p.pageId}`,{operationKey:createUlid(),expectedRevisionId:write.data.value.revisionId,host:'local.test',slug:`repair-${p.pageId}`});expect(pub.status).toBe(200);const hidden=await upload('unlisted.txt');
 expect((await f.app.request(`https://local.test/p/repair-${p.pageId}/media/${hidden.id}`,{},env)).status).toBe(404);
 const allowed=await f.app.request(`https://local.test/p/repair-${p.pageId}/media/${visible.id}`,{},env);expect(allowed.status).toBe(200);expect(await allowed.text()).toBe('secret bytes');
 const replacement=await upload('private.txt','updated bytes');
 expect(replacement).toMatchObject({id:visible.id,version:2});
 const media=`https://local.test/p/repair-${p.pageId}/media/${visible.id}`;
 const latest=await f.app.request(media,{},env);expect(latest.status).toBe(200);expect(await latest.text()).toBe('updated bytes');
 expect((await f.app.request(media+'?version=1',{},env)).status).toBe(404);
 const exact=await f.app.request(media+`?revision=${write.data.value.revisionId}`,{},env);expect(exact.status).toBe(200);expect(await exact.text()).toBe('secret bytes');
 const pinned = await f.request('PUT', `/api/pages/${p.pageId}/blocks`, {
   operationKey: createUlid(), expectedRevisionId: (await f.request('GET', `/api/pages/${p.pageId}`)).data.page.revisionId,
   blocks: [{id: createUlid(), blockType: 'media', treePosition: '1', content: {
     kind: 'file', source: {url: visible.downloadUrl, fileId: visible.id, name: 'private.txt'}, caption: '', alt: '',
   }}, {id: createUlid(), blockType: 'link-card', treePosition: '2', content: {
     url: visible.url, display: 'plain', previewState: 'refused',
   }}],
 });
 expect(pinned.status).toBe(200);
 expect((await f.app.request(media, {}, env)).status).toBe(404);
 expect((await f.app.request(media + '?version=2', {}, env)).status).toBe(404);
 const sharedPin = await f.app.request(media + '?version=1', {}, env);
 expect(sharedPin.status).toBe(200);
 expect(await sharedPin.text()).toBe('secret bytes');
 const copy = await f.request('POST', `/api/pages/${p.pageId}/duplicate`, { operationKey: createUlid(), containerId: f.containerId });
 expect(copy.status).toBe(200);
 const copiedPage = await f.request('GET', `/api/pages/${copy.data.value.pageId}`);
 const copiedFile = copiedPage.data.blocks[0].attachment;
 expect(copiedFile).toMatchObject({version: 1, name: 'private.txt'});
 expect(copiedFile.id).not.toBe(visible.id);
 const copiedBytes = await f.app.request(`https://local.test${copiedFile.url}`, { headers: {'x-test-actor': f.a} }, env);
 expect(copiedBytes.status).toBe(200);
 expect(await copiedBytes.text()).toBe('secret bytes');
 const copiedLink = copiedPage.data.blocks[1].content.url;
 expect(copiedLink).not.toBe(visible.url);
 const linkedBytes = await f.app.request(`https://local.test${copiedLink}`, { headers: {'x-test-actor': f.a} }, env);
 expect(linkedBytes.status).toBe(200);
 expect(await linkedBytes.text()).toBe('updated bytes');
 expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM files WHERE page_id=?').bind(copy.data.value.pageId).first('n')).toBe(2);
}}
 ]);
}}
])('$name', ({ run }) => run());

it("native collaboration sockets deliver durable edits and retain shared cursors across refreshes",async()=>{
 await runContentCases([
{name:"live room authenticates native sessions, broadcasts durable edits, and refuses stale same-block writes",run:async()=>{
 const f = await fixture(), blockId = createUlid();
 const created = await f.request('POST', '/api/pages', {
  operationKey: createUlid(), containerId: f.containerId, title: 'Live room', blocks: [block(blockId, 'Before')],
 });
 const pageId = created.data.value.pageId;
 const rooms = (env as unknown as { CONTENT_COLLABORATION: DurableObjectNamespace }).CONTENT_COLLABORATION;
 const room = rooms.get(rooms.idFromName(pageId));
 const sockets: WebSocket[] = [];
 async function connect(memberId: string) {
  const response = await room.fetch(`https://local.test/socket?pageId=${pageId}`, {
   headers: { Upgrade: 'websocket', cookie: await sessionFor(memberId) },
  });
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  socket.accept();
  sockets.push(socket);
  return socket;
 }
 function waitMessage(socket: WebSocket, type: string, matches = (_message: any) => true) {
  return new Promise<any>((resolve, reject) => {
   const timer = setTimeout(() => {
    socket.removeEventListener('message', listener);
    reject(new Error(`No matching ${type} message`));
   }, 4000);
   const listener = (event: MessageEvent) => {
    const message = JSON.parse(String(event.data));
    if (message.type !== type || !matches(message)) return;
    clearTimeout(timer);
    socket.removeEventListener('message', listener);
    resolve(message);
   };
   socket.addEventListener('message', listener);
  });
 }
 try {
  const a = await connect(f.a), b = await connect(f.b);
  const current = await f.request('GET', `/api/pages/${pageId}`);
  const expectedRevisionId = current.data.blocks[0].revisionId;
  const committed = waitMessage(a, 'committed');
  // Connection and heartbeat snapshots can arrive before the edited revision.
  const updated = waitMessage(b, 'snapshot', message =>
   message.document.blocks[0].revisionId !== expectedRevisionId);
  a.send(JSON.stringify({
   type: 'edit', blockId, operationKey: createUlid(), expectedRevisionId, content: { text: [{ text: 'Shared change' }] },
  }));
  const [receipt, broadcast] = await Promise.all([committed, updated]);
  expect(broadcast.document.blocks[0]).toMatchObject({
   revisionId: receipt.value.blockRevisionId, content: { text: [{ text: 'Shared change' }] },
  });
  const conflict = waitMessage(b, 'error');
  b.send(JSON.stringify({
   type: 'edit', blockId, operationKey: createUlid(), expectedRevisionId, content: { text: [{ text: 'Unsaved local' }] },
  }));
  expect((await conflict).code).toBe('BLOCK_CONFLICT');
  expect((await f.request('GET', `/api/pages/${pageId}`)).data.blocks[0].content.text[0].text).toBe('Shared change');
 } finally {
  for (const socket of sockets) socket.close();
 }
}},
{name:"presence snapshots and native sockets retain and deliver shared cursors across refreshes",run:async(fixture=repairFixture,page=repairPage,paragraph=repairParagraph)=>{
 // Independent fixtures exercise the same behaviour through both paths.
 for(const scenario of [async()=>{
 const f=await fixture(),p=await page(f),cursor={blockId:'block',offset:7};await updatePresence(f.ctx,p.pageId,'session-one',cursor);await refreshPresence(f.ctx,p.pageId,'session-one');const snapshot=await collaborationSnapshot({...f.ctx,actor:{...f.ctx.actor,id:f.b}},p.pageId);expect(snapshot.presence).toContainEqual(expect.objectContaining({id:f.a,sessionId:'session-one',cursor}));
},
async()=>{
 const f=await fixture(),p=await page(f);const {sessionFor}=await import('../../e2e/setup/fixtures');const rooms=(env as unknown as {CONTENT_COLLABORATION:DurableObjectNamespace}).CONTENT_COLLABORATION;const room=rooms.get(rooms.idFromName(p.pageId));const sockets:WebSocket[]=[];
 const connect=async(actor:string)=>{const r=await room.fetch(`https://local.test/socket?pageId=${p.pageId}`,{headers:{Upgrade:'websocket',cookie:await sessionFor(actor)}});expect(r.status).toBe(101);const socket=r.webSocket!;socket.accept();sockets.push(socket);return socket;};
 try{const a=await connect(f.a),b=await connect(f.b),cursor={blockId:'shared-block',offset:9};
 const seen=()=>new Promise<any>((resolve,reject)=>{const timeout=setTimeout(()=>{b.removeEventListener('message',listen);reject(new Error('Cursor was not delivered'));},3500);const listen=(event:MessageEvent)=>{const m=JSON.parse(String(event.data));if(m.type==='snapshot'&&m.presence.some((p:any)=>p.id===f.a&&p.cursor?.offset===9)){clearTimeout(timeout);b.removeEventListener('message',listen);resolve(m);}};b.addEventListener('message',listen);});
 let delivered=seen();a.send(JSON.stringify({type:'presence',cursor}));expect((await delivered).presence).toContainEqual(expect.objectContaining({id:f.a,cursor}));
 delivered=seen();b.send(JSON.stringify({type:'refresh'}));expect((await delivered).presence).toContainEqual(expect.objectContaining({id:f.a,cursor}));
 }finally{for(const socket of sockets)socket.close();}
}]){await resetDeployment();await scenario();}
}}
 ]);
});





it('idle sockets close within five seconds after direct-grant revocation or session expiry',async()=>{
 for(const run of [
  // Original case: revoking a direct grant closes an idle real socket before the revocation request completes
  async()=>{const f=await fixture();const container=await f.request('POST','/api/containers',{operationKey:createUlid(),name:'Socket private',visibility:'private'});const page=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:container.data.value.id,title:'Idle revoke'}),pageId=page.data.value.pageId;const grantInput={operationKey:createUlid(),targetKind:'page',targetId:pageId,principalKind:'member',principalId:f.b,level:'edit'};const grant=await f.request('POST','/api/sharing',grantInput);expect(grant.status).toBe(200);const {sessionFor}=await import('../../e2e/setup/fixtures');const cookie=await sessionFor(f.b);const rooms=(env as unknown as {CONTENT_COLLABORATION:DurableObjectNamespace}).CONTENT_COLLABORATION;const response=await rooms.get(rooms.idFromName(pageId)).fetch(`https://local.test/socket?pageId=${pageId}`,{headers:{Upgrade:'websocket',cookie}});expect(response.status).toBe(101);const socket=response.webSocket!;socket.accept();const close=new Promise<number>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Idle revoked socket stayed open past 5 seconds')),4500);socket.addEventListener('close',event=>{clearTimeout(timer);resolve(event.code);});});const {createApi}=await import('../../../src/core/app/hono');const native=createApi();const cookieA=await sessionFor(f.a);const revoked=await native.request('http://localhost:8787/api/sharing',{method:'POST',headers:{cookie:cookieA,'content-type':'application/json'},body:JSON.stringify({...grantInput,id:grant.data.value.id,operationKey:createUlid(),revoke:true})},env);expect(revoked.status,await revoked.clone().text()).toBe(200);expect(await close).toBe(1008);expect((await f.request('GET',`/api/pages/${pageId}`,undefined,f.b)).status).toBe(404);
  },
  // Original case: an idle socket closes within five seconds when its session expires without a mutation request
  async()=>{const f=await fixture();const p=await f.request('POST','/api/pages',{operationKey:createUlid(),containerId:f.containerId,title:'Expiring session'}),pageId=p.data.value.pageId;const {sessionFor}=await import('../../e2e/setup/fixtures');const cookie=await sessionFor(f.b,{expiresAt:new Date(Date.now()+1800).toISOString()});const rooms=(env as unknown as {CONTENT_COLLABORATION:DurableObjectNamespace}).CONTENT_COLLABORATION;const r=await rooms.get(rooms.idFromName(pageId)).fetch(`https://local.test/socket?pageId=${pageId}`,{headers:{Upgrade:'websocket',cookie}});expect(r.status).toBe(101);const socket=r.webSocket!;socket.accept();const closed=await new Promise<number>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Expired idle session stayed connected')),4800);socket.addEventListener('close',e=>{clearTimeout(timer);resolve(e.code);});});expect(closed).toBe(1008);
  }
 ]){await resetDeployment();await run();}
});

it('the native presence socket scopes positions to current page readers', async () => {
  const f = await fixture();
  const foreign = await seedWorkspace();
  const outsider = await seedMember(foreign.workspaceId, {
    role: 'owner', email: 'presence-outsider@test.invalid', displayName: 'Outside the workspace',
  });
  const origin = new URL(String(env.APP_URL)).origin;
  const app = createApi();
  const bindings = {...env, SLATE_PROFILE: 'core-wiki'};
  const cookies = await Promise.all([f.a, f.b, outsider.memberId].map(id => sessionFor(id)));
  const [owner, reader, otherWorkspace] = cookies;
  const write = async (route: string, data: unknown, method = 'POST') => {
    const response = await app.request(origin + route, {
      method, headers: {cookie: owner, origin, 'content-type': 'application/json'}, body: JSON.stringify(data),
    }, bindings);
    expect(response.status).toBe(200);
    return response.json<{value: {pageId: string; id: string}}>();
  };
  const {value: {id: containerId}} = await write('/api/containers', {
    operationKey: createUlid(), name: 'Private dispatch', visibility: 'private',
  });
  const blockId = createUlid();
  const sharedBlock = {...block(createUlid(), 'Next shift'), treePosition: '2'};
  const {value: {pageId}} = await write('/api/pages', {
    operationKey: createUlid(), containerId, title: 'Dispatch', blocks: [block(blockId, 'Private dispatch notes'), sharedBlock],
  });
  const path = `/api/collaboration/${pageId}/presence/socket`;
  const connect = (cookie?: string, from = origin) => app.request(origin + path, {
    headers: {upgrade: 'websocket', origin: from, ...(cookie ? {cookie} : {})},
  }, bindings);
  expect((await connect()).status).toBe(401);
  expect((await connect(owner, 'https://outside.test')).status).toBe(403);
  expect((await connect(otherWorkspace)).status).toBe(401);
  expect((await connect(reader)).status).toBe(404);
  await write('/api/sharing', {
    operationKey: createUlid(), targetKind: 'page', targetId: pageId, principalKind: 'member', principalId: f.b, level: 'view',
  });

  const sockets: WebSocket[] = [];
  try {
    for (const cookie of [owner, reader]) {
      const response = await connect(cookie);
      expect(response.status).toBe(101);
      const socket = response.webSocket!;
      socket.accept();
      sockets.push(socket);
    }
    const [ownerSocket, readerSocket] = sockets;
    type Frame = {type: string; observedAt: number; collaborators: import('../../../src/core/features/collaboration/presence').Collaborator[]};
    const receive = (socket: WebSocket, matches: (frame: Frame) => boolean) => new Promise<Frame>((resolve, reject) => {
      const listen = (event: MessageEvent) => {
        const frame: Frame = JSON.parse(String(event.data));
        if (!matches(frame)) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', listen);
        resolve(frame);
      };
      const timeout = setTimeout(() => {
        socket.removeEventListener('message', listen);
        reject(new Error('The expected collaborator position did not arrive'));
      }, 4000);
      socket.addEventListener('message', listen);
    });
    const viewport = {blockId, offset: 0.5};
    const received = receive(ownerSocket, frame => frame.collaborators.some(person =>
      person.id === f.b && person.viewport?.blockId === blockId));
    readerSocket.send(JSON.stringify({
      type: 'presence', active: true, viewport, cursor: {blockId, field: 0, anchor: 0, focus: 4, x: 25, y: 0},
    }));
    const frame = await received;
    expect(Object.keys(frame).sort()).toEqual(['collaborators', 'observedAt', 'type']);
    expect(frame.collaborators).toContainEqual(expect.objectContaining({id: f.b, viewport, editing: false, cursor: null}));

    const cleared = receive(ownerSocket, next => next.collaborators.some(person => person.id === f.b && person.viewport === null));
    readerSocket.send(JSON.stringify({type: 'presence', active: false, cursor: null, viewport: {...viewport, offset: 0.6}}));
    readerSocket.send(JSON.stringify({type: 'presence', active: false, cursor: null, viewport: null}));
    await cleared;

    await env.DB.prepare('INSERT INTO workspace_policies VALUES (?,?,?)')
      .bind(f.w, JSON.stringify({'page.lifecycle.v1': 'draft-then-publish'}), now).run();
    const document = await app.request(origin + `/api/pages/${pageId}`, {headers: {cookie: owner}}, bindings);
    expect(document.status).toBe(200);
    const original = (await document.json<{blocks: {id: string; revisionId: string}[]}>()).blocks.find(item => item.id === blockId)!;
    await write(`/api/pages/${pageId}/blocks/${blockId}`, {
      operationKey: createUlid(), expectedRevisionId: original.revisionId, content: {text: [{text: 'Working notes'}]},
    }, 'PATCH');
    const draftCursor = {blockId, field: 0, anchor: 0, focus: 10, x: 90, y: 0};
    const draftObserved = receive(readerSocket, next => next.collaborators.some(person => person.id === f.a && person.editing));
    ownerSocket.send(JSON.stringify({type: 'presence', active: true, cursor: draftCursor, viewport}));
    expect((await draftObserved).collaborators).toContainEqual(expect.objectContaining({id: f.a, cursor: null, viewport: null}));

    const sharedViewport = {blockId: sharedBlock.id, offset: 0.25};
    const sharedCursor = {...draftCursor, blockId: sharedBlock.id, focus: 3, x: 25};
    const sharedObserved = receive(readerSocket, next => next.collaborators.some(person =>
      person.id === f.a && person.viewport?.blockId === sharedBlock.id));
    ownerSocket.send(JSON.stringify({type: 'presence', active: true, cursor: sharedCursor, viewport: sharedViewport}));
    expect((await sharedObserved).collaborators).toContainEqual(expect.objectContaining({
      id: f.a, cursor: sharedCursor, viewport: sharedViewport,
    }));
  } finally {
    for (const socket of sockets) socket.close();
  }
});
