import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { unzipSync, strFromU8, strToU8, zipSync } from 'fflate';
import { createApi } from '../../../src/core/app/hono';
import { parseNotionWorkspace } from '../../../src/core/features/imports/notion/workspace';
import { parseCsv } from '../../../src/core/features/imports/csv';
import { resetDatabase } from '../setup/reset-database';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';

async function fixture(name: string) {
  const result = await (env as typeof env & {TEST_IMPORT_FIXTURES:Fetcher}).TEST_IMPORT_FIXTURES.fetch('https://fixtures/'+name);
  expect(result.status).toBe(200);
  return new File([await result.arrayBuffer()],name);
}

it('moves a Notion workspace and its separate member roster with accounted losses, private readback and safe replay', async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'lina@example.com',displayName:'Lina Nyström',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId,{freshProof:true}), app = createApi();
  const request = (path:string, body?:FormData|Record<string,unknown>, as=cookie) =>
    app.request('https://slate.test/api'+path,{method:body?'POST':'GET',
      headers:{Cookie:as,Origin:"https://slate.test",...(body && !(body instanceof FormData)?{'Content-Type':'application/json'}:{})},
      ...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{})},env);
  const ok = async (path:string, body?:FormData|Record<string,unknown>) => {
    const res = await request(path,body), json = await res.json() as any;
    expect(res.status,JSON.stringify(json)).toBe(200);
    return json;
  };
  const count = (table:string) => env.DB.prepare('SELECT count(*) AS n FROM '+table).first<number>('n');
  const zip = await fixture('Northline.zip'), roster = await fixture('members.csv');
  const rosterForm = new FormData(); rosterForm.set('file',roster);
  const path = '/imports/notion-members/';
  expect((await request(path+'preview',rosterForm,'')).status).toBe(401);
  const preview = await ok(path+'preview',rosterForm);
  expect(preview.people).toEqual({input:25,carried:22,reported:3});
  expect(preview.groupMemberships).toEqual({input:23,carried:22,reported:1});
  expect(preview.entries.filter((p:{reason?:string})=>p.reason).map((p:{reason:string})=>p.reason)).toEqual([
    'Guest page grants are absent from the member CSV','Source role has no equivalent Slate role','Duplicate roster row',
  ]);
  expect(await count('members')).toBe(1);
  rosterForm.set('fingerprint','stale');
  expect((await request(path+'apply',rosterForm)).status).toBe(409);
  rosterForm.set('fingerprint',preview.fingerprint);
  expect((await request(path+'apply',rosterForm,await sessionFor(owner.memberId))).status).toBe(403);
  const complete = await ok(path+'apply',rosterForm);
  expect(await ok(path+'apply',rosterForm)).toEqual(complete);
  const rosterRows = parseCsv(await roster.text()).slice(1,23);
  const directory = await ok('/members'), groups = await ok('/groups');
  expect(directory.items).toHaveLength(22);
  for (const [email,first,last,role,group] of rosterRows) {
    const member = directory.items.find((m:{email:string})=>m.email===email);
    expect(member).toMatchObject({displayName:first+' '+last,role:role==='Workspace owner'?'owner':'member',memberKind:'member'});
    expect(groups.items.find((g:{name:string})=>g.name===group).memberIds).toContain(member.id);
  }
  const memberCookie = await sessionFor(complete.entries[1].targetId,{freshProof:true});
  expect((await request(path+'apply',rosterForm,memberCookie)).status).toBe(403);
  expect(await count('mail_deliveries')).toBe(0);
  expect(await count('invitations')).toBe(0);

  const content = new FormData(); content.set('file',zip); content.set('format','notion-workspace'); content.set('operationKey','northline-content');
  const {id} = await ok('/imports',content), jobPath = '/imports/'+id;
  let job = await ok(jobPath+'/preview',{});
  expect(job.report.sourceCounts).toMatchObject({pages:81,records:72,databases:1,files:1});
  expect(job.report.unmapped).toContainEqual(expect.objectContaining({label:'Archive file was not present',detail:expect.stringMatching(/retired-map\.pdf$/)}));
  expect(await count('pages')).toBe(0);
  job = await ok(jobPath+'/apply',{fingerprint:job.report.fingerprint});
  for (let n=0; job.state!=='completed' && n<100; n++) job = await ok(jobPath+'/resume',{});
  expect(job.state).toBe('completed');
  expect(job.counts).toMatchObject({pages:82,versions:82,records:72,databases:1,files:1,containers:1});
  expect((await ok('/imports',content)).id).toBe(id);
  expect(await count('federation_imports')).toBe(1);
  expect(await count('database_records')).toBe(72);
  expect(await count('pages')).toBe(82);
  const db = await env.DB.prepare('SELECT id,page_id FROM databases').first<{id:string;page_id:string}>();
  const records = (await env.DB.prepare('SELECT p.id,p.title,p.parent_page_id FROM database_records r JOIN pages p ON p.id=r.page_id').all<{id:string;title:string;parent_page_id:string}>()).results;
  expect(records.every(r=>r.parent_page_id===db!.page_id)).toBe(true);
  const archive = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  const table = Object.keys(archive).find(name=>name.endsWith('_all.csv'))!;
  const [header,...rows] = parseCsv(strFromU8(archive[table]!).replace(/^\uFEFF/,''));
  for (const row of [rows[0]!,rows[1]!,rows[2]!,rows[3]!,rows.at(-1)!]) {
    const record = records.find(r=>r.title===row[0])!;
    const recordPath = '/databases/'+db!.id+'/records/'+record.id;
    const view = await ok(recordPath);
    for (const [i,key] of header!.entries()) {
      const field = view.fields.find((f:{name:string})=>f.name===key);
      expect(view.values[field.id]).toEqual(key==='Complete'?row[i]==='Yes':row[i]);
    }
    expect((await request(recordPath,undefined,memberCookie)).status).toBe(404);
    expect((await request(recordPath,undefined,'')).status).toBe(401);
  }
  const file = await env.DB.prepare('SELECT id,page_id FROM files').first<{id:string;page_id:string}>();
  const media = await request('/media/'+file!.id);
  expect(await media.text()).toBe('Calibration interval 90 days. ±0.3 mm.\n');
  const page = await ok('/pages/'+file!.page_id);
  expect(JSON.stringify(page.blocks)).toContain('Calibration notes');
  expect(await count('mail_deliveries')).toBe(0);
  expect(await count('invitations')).toBe(0);
},120_000);

it('refuses ambiguous or stale member mappings and never restores access from an old roster receipt',async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'operator@example.com',displayName:'Company operator',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId,{freshProof:true});
  const app = createApi(), prefix='Email,First Name,Last Name,Role,Groups,User ID\r\n';
  const rows = [
    'aria@example.com,Aria,Ng,Member,Accounts,3e08761a-c998-4c26-9dbb-108e18919f10',
    'collision@example.com,Pat,Li,Member,,5afbcd00-b01c-41d9-85b4-6d51fd497407',
    'collision@example.com,Bo,Li,Workspace owner,,633a2ee9-e854-44fa-bde3-0000ed13297e',
  ];
  const invoke = async (mode:string,csv:string,fingerprint?:string) => {
    const form=new FormData();form.set('file',new File([csv],'directory.csv'));
    if(fingerprint)form.set('fingerprint',fingerprint);
    return app.request('https://slate.test/api/imports/notion-members/'+mode,{method:'POST',headers:{cookie,origin:'https://slate.test'},body:form},env);
  };
  expect((await invoke('preview','Name,Email\nFirst,person@example.com')).status).toBe(400);
  const csv=prefix+rows.join('\r\n');
  const initial=await (await invoke('preview',csv)).json<any>();
  expect(initial.people).toEqual({input:3,carried:1,reported:2});
  expect(initial.entries.slice(1).every((r:{reason:string})=>r.reason==='Conflicting identity rows in roster')).toBe(true);
  const group=await app.request('https://slate.test/api/groups',{method:'POST',headers:{cookie,origin:'https://slate.test','content-type':'application/json'},
    body:JSON.stringify({operationKey:'existing-accounts-group',name:'Accounts',memberIds:[owner.memberId]})},env);
  expect(group.status).toBe(200);
  expect((await invoke('apply',csv,initial.fingerprint)).status).toBe(409);
  const reviewed=await (await invoke('preview',csv)).json<any>();
  expect(reviewed.memberships[0].reason).toBe('Existing Slate group may grant additional access');
  const applied=await invoke('apply',csv,reviewed.fingerprint);
  expect(applied.status).toBe(200);
  const member=reviewed.entries[0].targetId;
  expect(await env.DB.prepare('SELECT count(*) AS n FROM group_members').first('n')).toBe(1);
  await env.DB.prepare("UPDATE members SET status='removed' WHERE id=?").bind(member).run();
  expect((await invoke('apply',csv,reviewed.fingerprint)).status).toBe(200);
  expect(await env.DB.prepare('SELECT status FROM members WHERE id=?').bind(member).first('status')).toBe('removed');
  const updated=await (await invoke('preview',csv+'\r\n')).json<any>();
  expect(updated.people.carried).toBe(0);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM mail_deliveries').first('n')).toBe(0);
});

it('preserves punctuation in the exported title and accepts a full database without any Markdown children', () => {
  const id = 'e122d5050c9f4a60ab17b94a667e1a30';
  const parse = (name:string,body:string) => parseNotionWorkspace({name:'Workspace.zip',bytes:zipSync({[name]:strToU8(body)})});
  expect(parse('Field notes '+id+'.md','# Ops / field_notes\n\nReady.').pages[0]?.title).toBe('Ops / field_notes');
  const csv = parse('Survey '+id+'_all.csv','Name,Status\r\nBrief,Archived\r\n,\r\n');
  expect(csv.databases).toHaveLength(1);
  expect(csv.records[0]?.fields).toEqual({Name:'Brief',Status:'Archived'});
  expect(csv.records).toHaveLength(2);
  expect(csv.records[1]?.fields).toEqual({Name:null,Status:null});
  expect(csv.report.warnings).toContainEqual(expect.objectContaining({sourceId:csv.records[1]?.sourceId,label:expect.stringContaining("no title")}));
  expect(csv.report.unmapped).toEqual([]);
});
