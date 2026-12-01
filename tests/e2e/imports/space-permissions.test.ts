import {beforeEach, expect, it} from 'vitest';
import {env} from 'cloudflare:test';
import {strToU8, zipSync} from 'fflate';
import {createApi} from '../../../src/core/app/hono';
import {seedGroup, seedMember, seedWorkspace, sessionFor} from '../setup/fixtures';
import {resetDatabase} from '../setup/reset-database';

beforeEach(async () => {
 await resetDatabase(env.DB);
 await env.DB.exec('DROP TABLE IF EXISTS _rer_deploy_migrations');
});

function serverArchive() {
 const group = (name: string) => `<property name="group">${name}</property>`;
 const user = '<property name="userSubject" class="ConfluenceUserImpl"><id name="key">source-admin</id></property>';
 const space = (id: number) => `<property name="space" class="Space"><id name="id">${id}</id></property>`;
 const permission = (id: number, type: string, subject = '', owner = '') =>
  `<object class="SpacePermission"><id name="id">${id}</id><property name="type">${type}</property>${owner}${subject}</object>`;
 const page = (id: number, title: string, spaceId: number, parent?: number) =>
  `<object class="Page"><id name="id">${id}</id><property name="title">${title}</property>${space(spaceId)}${parent ? `<property name="parentId">${parent}</property>` : ''}<property name="body"><![CDATA[<p>${title} body</p>]]></property></object>`;
 const xml = `<hibernate-generic>
  <object class="Space"><id name="id">10</id><property name="name">Operations</property>
   <collection name="permissions"><element class="SpacePermission"><id name="id">31</id></element><element class="SpacePermission"><id name="id">39</id></element></collection>
  </object>
  <object class="Space"><id name="id">11</id><property name="name">Handbook</property></object>
  <object class="Space"><id name="id">12</id><property name="name">Personal notes</property><property name="spaceType">personal</property></object>
  <object class="ConfluenceUserImpl"><id name="key">source-admin</id><property name="name">Confluence administrator</property></object>
  ${permission(31, 'VIEWSPACE', group('source-readers') + '<property name="group"><id name="name">source-readers</id></property>')}
  ${permission(32, 'VIEWSPACE', group('source-editors'), space(10))}
  ${permission(33, 'EDITSPACE', group('source-editors'), space(10))}
  ${permission(34, 'SETSPACEPERMISSIONS', user, space(10))}
  ${permission(35, 'VIEWSPACE', '', space(10))}
  ${permission(36, 'EXPORTSPACE', group('source-readers'), space(10) + '<property name="creationDate">2024-01-01</property>')}
  ${permission(37, 'VIEWSPACE', group('confluence-users'), space(11))}
  ${permission(38, 'COMMENT', group('confluence-users'), space(11))}
  ${permission(39, 'ADDPAGE', group('source-outsiders'), space(11))}
  ${permission(50, 'VIEWSPACE', group('confluence-users'), space(12))}
  ${page(20, 'Operations guide', 10)}
  ${page(21, 'Restricted runbook', 10, 20)}
  ${page(22, 'Licensed handbook', 11)}
  ${page(23, 'Runbook section', 10, 21)}
  ${page(24, 'Restricted nested notes', 10, 23)}
  ${page(25, 'Personal page', 12)}
  ${page(26, 'Separate view and edit restrictions', 10)}
  <object class="ContentPermissionSet"><id name="id">40</id><property name="contentId">21</property><property name="type">EDIT</property></object>
  <object class="ContentPermission"><id name="id">41</id><property name="owningSet"><id name="id">40</id></property><property name="groupName">source-readers</property></object>
  <object class="ContentPermission"><id name="id">42</id><property name="owningSet"><id name="id">40</id></property><property name="groupName">source-outsiders</property></object>
  <object class="ContentPermissionSet"><id name="id">43</id><property name="contentId">24</property><property name="type">VIEW</property></object>
  <object class="ContentPermission"><id name="id">44</id><property name="owningSet"><id name="id">43</id></property><property name="groupName">source-editors</property></object>
  <object class="ContentPermission"><id name="id">45</id><property name="owningSet"><id name="id">43</id></property><property name="groupName">source-readers</property></object>
  <object class="ContentPermissionSet"><id name="id">46</id><property name="contentId">26</property><property name="type">VIEW</property></object>
  <object class="ContentPermission"><id name="id">47</id><property name="owningSet"><id name="id">46</id></property><property name="groupName">source-readers</property></object>
  <object class="ContentPermissionSet"><id name="id">48</id><property name="contentId">26</property><property name="type">EDIT</property></object>
  <object class="ContentPermission"><id name="id">49</id><property name="owningSet"><id name="id">48</id></property><property name="groupName">source-editors</property></object>
 </hibernate-generic>`;
 return zipSync({'entities.xml': strToU8(xml)});
}

it('IMP-011 — reviews Server and Data Center space grants and applies the reviewed access without publishing pages', async () => {
 const {workspaceId} = await seedWorkspace();
 const foreign = await seedWorkspace();
 const owner = await seedMember(workspaceId, {email:'owner@space-import.test', displayName:'Importing owner', role:'owner', isSetupOwner:true});
 const member = (name: string, workspace = workspaceId) => seedMember(workspace, {email:`${name}@space-import.test`, displayName:name, role:'member'});
 const [viewer, editor, admin, outsider, foreignMember] = await Promise.all([
  member('viewer'), member('editor'), member('admin'), member('outsider'), member('other-company', foreign.workspaceId),
 ]);
 const readers = await seedGroup(workspaceId, {name:'Destination readers', memberIds:[viewer.memberId]});
 const editors = await seedGroup(workspaceId, {name:'Destination editors', memberIds:[editor.memberId]});
 const outsiders = await seedGroup(workspaceId, {name:'Destination outsiders', memberIds:[outsider.memberId]});
 const foreignGroup = await seedGroup(foreign.workspaceId, {name:'Other company', memberIds:[foreignMember.memberId]});
 const [cookie, viewerCookie, editorCookie, adminCookie, outsiderCookie, foreignCookie] = await Promise.all(
  [owner, viewer, editor, admin, outsider, foreignMember].map(person => sessionFor(person.memberId)),
 );
 const app = createApi();
 const request = (path: string, {as = cookie, method = 'GET', body}: {as?: string; method?: string; body?: unknown} = {}) =>
  app.request(`https://slate.example${path}`, {
   method, headers:{...(as ? {Cookie:as} : {}), ...(body === undefined || body instanceof FormData ? {} : {'Content-Type':'application/json'})},
   ...(body === undefined ? {} : {body:body instanceof FormData ? body : JSON.stringify(body)}),
  }, env);
 const read = async (path: string, options?: Parameters<typeof request>[1]) => {
  const response = await request(path, options), value = await response.json() as any;
  expect(response.status, JSON.stringify(value)).toBe(200);
  return value;
 };

 const form = new FormData();
 form.set('file', new File([serverArchive()], 'confluence-server.zip'));
 form.set('format', 'confluence-space');
 form.set('operationKey', crypto.randomUUID());
 let job = await read('/api/imports', {method:'POST', body:form});
 const base = `/api/imports/${job.id}`;
 const step = (action: string, body: unknown = {}) => read(`${base}/${action}`, {method:'POST', body});
 job = await step('preview');
 expect(job.state).toBe('preview');
 expect(job.report.mappings).toEqual([]);
 expect(job.report.physicalRows.container_grants).toBe(4);
 const permissions = job.report.spacePermissions;
 expect(permissions).toHaveLength(6);
 expect(permissions).toEqual(expect.arrayContaining([
  expect.objectContaining({sourceId:'confluence-space:10', principalSourceId:'confluence-group:source-readers', roles:['VIEWSPACE','EXPORTSPACE'], level:'view', detail:expect.stringContaining('No additional Slate rights for EXPORTSPACE')}),
  expect.objectContaining({sourceId:'confluence-space:10', principalSourceId:'confluence-group:source-editors', roles:['VIEWSPACE','EDITSPACE'], level:'edit'}),
  expect.objectContaining({sourceId:'confluence-space:10', principalSourceId:'confluence-member:source-admin', level:'full', detail:expect.stringContaining('container administration')}),
  expect.objectContaining({sourceId:'confluence-space:10', principalKind:'anonymous', detail:expect.stringContaining('Anonymous access is omitted')}),
  expect.objectContaining({sourceId:'confluence-space:11', principalKind:'licensed', level:'comment'}),
  expect.objectContaining({sourceId:'confluence-space:12', principalKind:'licensed', detail:expect.stringContaining('General access is omitted')}),
 ]));
 expect((await read(`${base}/report/spacePermissions`)).items).toEqual(permissions);
 expect((await request(`${base}/report/spacePermissions`, {as:outsiderCookie})).status).toBe(404);
 expect(job.report.unmapped).toContainEqual(expect.objectContaining({sourceId:'confluence-space-permission:39'}));
 expect(job.report.unmapped).toContainEqual(expect.objectContaining({sourceId:'confluence-space-permission:36', detail:'creationDate'}));
 expect(job.report.unmapped).toContainEqual(expect.objectContaining({sourceId:'confluence-page:26', detail:expect.stringContaining('no matching source view grant')}));
 expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM container_grants').first('count')).toBe(0);
 const groupMapping = (name: string, targetId: string) => ({kind:'group', sourceId:`confluence-group:${name}`, targetId});
 const mappings = [
  groupMapping('source-readers', readers.groupId), groupMapping('source-editors', editors.groupId),
  groupMapping('source-outsiders', outsiders.groupId),
  {kind:'member', sourceId:'confluence-member:source-admin', targetId:admin.memberId},
 ];
 const invalid = await request(`${base}/preview`, {method:'POST', body:{mappings:[groupMapping('source-readers', foreignGroup.groupId)]}});
 expect(invalid.status).toBe(409);
 job = await step('preview', {mappings});
 expect(job.report.mappings).toEqual(mappings);
 expect(job.report.physicalRows.container_grants).toBe(7);
 expect(job.report.spacePermissions.find((item: {principalSourceId:string}) => item.principalSourceId === mappings[0]!.sourceId).detail).toContain('Uses the reviewed mapping');
 expect(job.report.unmapped).toContainEqual(expect.objectContaining({label:'Restricted runbook', detail:expect.stringContaining('confluence-group:source-outsiders')}));
 expect(job.report.unmapped).toContainEqual(expect.objectContaining({label:'Restricted nested notes', detail:expect.stringContaining('restricted Confluence ancestor')}));
 expect(job.report.warnings).toContainEqual(expect.objectContaining({label:'Restricted runbook', detail:expect.stringContaining('capped at the reviewed space grant (view)')}));
 const idFor = (label: string) => job.report.wouldCreate.find((entry: {label:string}) => entry.label === label).targetId as string;
 const operations = idFor('Operations'), guide = idFor('Operations guide'), restricted = idFor('Restricted runbook'), handbook = idFor('Licensed handbook');
 const nested = idFor('Restricted nested notes'), personal = idFor('Personal page');
 const separatelyRestricted = idFor('Separate view and edit restrictions');
 expect((await request(`/api/pages/${guide}`, {as:viewerCookie})).status).toBe(404);

 job = await step('apply', {fingerprint:job.report.fingerprint});
 for (let n = 0; job.state !== 'completed' && n < 30; n++) job = await step('resume');
 expect(job.state).toBe('completed');
 const grants = await read(`/api/sharing/containers/${operations}`, {as:adminCookie});
 expect(grants.items.map(({principalKind,principalId,level}:{principalKind:string;principalId:string;level:string}) => [principalKind, principalId, level])).toEqual(expect.arrayContaining([
  ['member', owner.memberId, 'full'], ['member', admin.memberId, 'full'],
  ['group', readers.groupId, 'view'], ['group', editors.groupId, 'edit'],
 ]));
 expect(grants.items).toHaveLength(4);
 expect((await request(`/api/sharing/containers/${operations}`, {as:editorCookie})).status).toBe(403);
 for (const [id, as, status] of [
  [guide, viewerCookie, 200], [guide, editorCookie, 200], [guide, adminCookie, 200],
  [guide, outsiderCookie, 404], [guide, foreignCookie, 401], [restricted, viewerCookie, 200],
  [restricted, editorCookie, 404], [restricted, adminCookie, 404], [restricted, outsiderCookie, 404],
  [nested, viewerCookie, 200], [nested, editorCookie, 404], [nested, cookie, 200],
  [separatelyRestricted, viewerCookie, 200], [separatelyRestricted, editorCookie, 404],
  [handbook, outsiderCookie, 200], [handbook, foreignCookie, 401],
  [personal, outsiderCookie, 404], [personal, cookie, 200],
 ] as const) {
  expect((await request(`/api/pages/${id}`, {as})).status, `access to ${id}`).toBe(status);
 }
 const {page} = await read(`/api/pages/${guide}`, {as:viewerCookie});
 const edit = (id: string, as: string, revisionId: string) => request(`/api/pages/${id}`, {
  as, method:'PATCH', body:{operationKey:crypto.randomUUID(), expectedRevisionId:revisionId, properties:{title:'Updated operations guide'}},
 });
 expect((await edit(guide, viewerCookie, page.revisionId)).status).toBe(404);
 expect((await edit(guide, editorCookie, page.revisionId)).status).toBe(200);
 const runbook = await read(`/api/pages/${restricted}`, {as:viewerCookie});
 expect((await edit(restricted, viewerCookie, runbook.page.revisionId)).status).toBe(404);
 for (const id of [guide, restricted, handbook, nested, personal]) {
  expect((await request(`/api/pages/${id}`, {as:''})).status).toBe(401);
  expect((await request(`/p/${id}`, {as:''})).status).toBe(404);
 }
 expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM public_exposures').first('count')).toBe(0);

 const {page: destination} = await read(`/api/pages/${personal}`);
 form.set('operationKey', crypto.randomUUID());
 form.set('destinationPageId', personal);
 form.set('expectedRevisionId', destination.revisionId);
 form.set('mode', 'children');
 const childUpload = await read('/api/imports', {method:'POST', body:form});
 const childStep = (action: string, body: unknown = {}) =>
  read(`/api/imports/${childUpload.id}/${action}`, {method:'POST', body});
 let childJob = await childStep('preview', {mappings});
 expect(childJob.report.counts.containers).toBe(0);
 expect(childJob.report.warnings).toContainEqual(expect.objectContaining({detail:expect.stringContaining('Space grants require an import into a new container')}));
 const childRunbook = childJob.report.wouldCreate.find((entry: {label:string}) => entry.label === 'Restricted runbook').targetId;
 childJob = await childStep('apply', {fingerprint:childJob.report.fingerprint});
 for (let n = 0; childJob.state !== 'completed' && n < 30; n++) childJob = await childStep('resume');
 expect(childJob.state).toBe('completed');
 expect((await request(`/api/pages/${childRunbook}`, {as:viewerCookie})).status).toBe(404);
 expect((await request(`/api/pages/${childRunbook}`, {as:editorCookie})).status).toBe(404);
 expect((await request(`/api/pages/${childRunbook}`)).status).toBe(200);
 expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM container_grants').first('count')).toBe(7);
});
