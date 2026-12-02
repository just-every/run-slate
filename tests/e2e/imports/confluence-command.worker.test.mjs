import {env} from 'cloudflare:test';
import {expect,it} from 'vitest';
import {moveConfluenceFiles} from '../../../scripts/move-from-confluence.mjs';
import {seedMember,seedWorkspace,sessionFor} from '../setup/fixtures';
import {resetDatabase} from '../setup/reset-database';
import {createApi} from '../../../src/core/app/hono';

it('runs the agent with both export files through HTTP and retains group-only space access for review', async()=>{
  await resetDatabase(env.DB);
  const {workspaceId}=await seedWorkspace();
  const {memberId}=await seedMember(workspaceId,{role:'owner',email:'ops-owner@example.com',displayName:'Owner'});
  const cookie=await sessionFor(memberId,{freshProof:true});
  const files=env.TEST_IMPORT_FIXTURES;
  const load=async name=>new Uint8Array(await (await files.fetch('https://fixtures/'+name)).arrayBuffer());
  const app=createApi(),origin='https://slate.test';
  const call=async (path,options)=>{
    const res=await app.request(origin+path,{...options,headers:{Origin:origin,Cookie:cookie,...options?.headers}},env);
    const data=await res.json();
    expect(res.status,data.message).toBe(200);
    return data;
  };
  const stages=new Map();
  const input={call,name:'northwind-ops.zip',archive:await load('northwind-ops.zip'),roster:await load('users.csv'),
    site:'northwind.atlassian.net',roleColumn:'Role - Confluence - northwind',stage:(name,data)=>stages.set(name,data)};
  await moveConfluenceFiles(input);
  expect(stages.get('proposed access').entries.filter(entry=>entry.reason)).toHaveLength(5);
  const review=stages.get('move review').fingerprint;
  const {job,rosterReceipt}=await moveConfluenceFiles({...input,apply:true,review});
  expect(job.state).toBe('completed');
  expect(job.counts.pages).toBe(98);
  expect(job.report.mappings).toHaveLength(66);
  expect(job.report.access.mappedLiveGrants).toBe(0);
  expect(rosterReceipt.counts).toEqual({input:73,active:67,toCreate:0,notCarried:6});
  const page=job.report.created.find(entry=>entry.sourceId==='confluence-page:71001');
  expect((await call('/api/pages/'+page.targetId)).page.title).toBe('Café 東京 — launch');
  const memberCookie=await sessionFor(rosterReceipt.entries[1].memberId);
  expect((await app.request(origin+'/api/pages/'+page.targetId,{headers:{Cookie:memberCookie}},env)).status).toBe(404);
  const repeated=await moveConfluenceFiles({...input,name:'another-download.zip',apply:true,review});
  expect(repeated.job.id).toBe(job.id);
  expect(repeated.job.revisionId).toBe(job.revisionId);
  for(const table of ['invitations','mail_deliveries']) expect(await env.DB.prepare('SELECT COUNT(*) n FROM '+table).first('n')).toBe(0);
},90000);
