import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnvironment } from '../../../app/types';
import { featureContext, type FeatureContext } from '../../../app/feature-context';
import { ApiProblem } from '../../../app/problems';
import { commitOperation, mutationGuard, requestHash } from '../../../app/operations';
import { personInitials } from '../../../shared/person-identity';
import { requireWorkspaceOwner } from '../../sharing/current-access';
import { requireStepUp } from '../../session/step-up';
import { identityRevision } from '../../workspace/revisions';
import { parseCsv, validateCsvTable } from '../csv';
import { ImportError } from '../errors';

interface SourcePerson { row: number; sourceId: string; email: string; name: string; role: string; groups: string[] }
interface NativePerson { id: string; email: string; name: string; role: string; status: string; kind: string }
interface Entry { row: number; group?: number; sourceId?: string; targetId?: string; reason?: string }
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

function readRoster(text: string): SourcePerson[] {
  try {
    const { header, records } = validateCsvTable(parseCsv(text,{preserveEmptyRecords:true}));
    const columns = header.map(name => name.trim().toLowerCase());
    const positions = [['user id'], ['email'], ['first name'], ['last name'], ['role'], ['permission groups', 'groups']]
      .map(names => columns.findIndex(name => names.includes(name)));
    if (positions.includes(-1) || columns.length !== positions.length)
      throw new ImportError('IMPORT_FORMAT_INVALID', 'Expected the six columns from Notion’s Export members as CSV.');
    return records.map((record, i) => {
      const [id, email, first, last, role, groups] = positions.map(pos => record[pos]!.trim()) as [string,string,string,string,string,string];
      return { row: i + 1, sourceId: id.toLowerCase(), email: email.toLowerCase(), name: [first,last].filter(Boolean).join(' '),
        role: role.toLowerCase(), groups: [...new Set(groups.split(',').map(group => group.trim()).filter(Boolean))] };
    });
  } catch (cause) {
    if (cause instanceof ImportError) throw new ApiProblem(400, cause.code, cause.message);
    throw cause;
  }
}

async function planRoster(ctx: FeatureContext, rows: SourcePerson[]) {
  const workspace = ctx.actor.workspaceId;
  const db = ctx.db;
  const [people, groups, links] = await Promise.all([
    db.prepare('SELECT id,email,display_name AS name,role,status,member_kind AS kind FROM members WHERE workspace_id=?').bind(workspace).all<NativePerson>(),
    db.prepare('SELECT id,name FROM groups WHERE workspace_id=?').bind(workspace).all<{id:string;name:string}>(),
    db.prepare('SELECT gm.group_id,gm.member_id FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE g.workspace_id=?').bind(workspace).all<{group_id:string;member_id:string}>(),
  ]);
  const byId = new Map(people.results.map(p => [p.id,p]));
  const byEmail = new Map(people.results.map(p => [p.email.toLowerCase(),p]));
  const byGroup = new Map(groups.results.map(g => [g.name,g.id]));
  const existingLinks = new Set(links.results.map(l => JSON.stringify([l.group_id,l.member_id])));
  const sourceGroups = [...new Set(rows.flatMap(person => person.groups))];
  const groupNumber = new Map(sourceGroups.map((name,index) => [name,index+1]));
  const createdGroups = new Map<string,string>();
  const statements: D1PreparedStatement[] = [];
  const entries: Entry[] = [], memberships: Entry[] = [];
  const identities = new Map<string,string>(), conflicts = new Set<string>(), seen = new Set<string>();
  for (const {row: _row, ...person} of rows) {
    const signature = JSON.stringify(person);
    for (const key of ['id:'+person.sourceId,'email:'+person.email]) {
      if (identities.has(key) && identities.get(key) !== signature) conflicts.add(key);
      identities.set(key, signature);
    }
  }

  for (const person of rows) {
    const {sourceId,email,name,groups: names} = person;
    const source = {row: person.row, ...(uuid.test(sourceId) ? {sourceId} : {})};
    const nativeId = workspace + ':notion:' + sourceId;
    const bySource = byId.get(nativeId), existing = bySource ?? byEmail.get(email);
    const role = person.role === 'workspace owner' ? 'owner' : 'member';
    let reason: string | undefined;
    if (!uuid.test(sourceId) || !name || name.length > 200 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      reason = 'Invalid user ID, name or email';
    else if (conflicts.has('id:'+sourceId) || conflicts.has('email:'+email)) reason = 'Conflicting identity rows in roster';
    else if (seen.has(sourceId)) reason = 'Duplicate roster row';
    else if (person.role === 'guest') reason = 'Guest page grants are absent from the member CSV';
    else if (!['member','workspace owner'].includes(person.role)) reason = 'Source role has no equivalent Slate role';
    else if (existing && (existing.email.toLowerCase() !== email || existing.status !== 'active' || existing.kind !== 'member' || existing.role !== role || existing.name !== name))
      reason = 'Existing Slate identity, role, name or status differs';
    seen.add(sourceId);
    if (reason) {
      entries.push({...source,reason});
      for (const group of names) memberships.push({...source,group:groupNumber.get(group),reason});
      continue;
    }
    const id = existing?.id ?? nativeId;
    entries.push({...source,targetId:id});
    if (!existing) statements.push(db.prepare(`INSERT INTO members
      (id,workspace_id,email,display_name,initials,role,member_kind,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'member','active',?,?)`).bind(id,workspace,email,name,personInitials(name,email),role,ctx.now,ctx.now));

    for (const group of names) {
      const membership = {...source, group:groupNumber.get(group)};
      if (group.length > 160) {
        memberships.push({...membership,reason:'Group name exceeds the Slate limit'});
        continue;
      }
      const prior = byGroup.get(group);
      if (prior && !existingLinks.has(JSON.stringify([prior,id]))) {
        memberships.push({...membership,reason:'Existing Slate group may grant additional access',targetId:prior});
        continue;
      }
      let groupId = prior ?? createdGroups.get(group);
      if (!groupId) {
        groupId = workspace + ':notion-group:' + await requestHash(group);
        createdGroups.set(group,groupId);
        statements.push(db.prepare('INSERT INTO groups (id,workspace_id,name,created_at,updated_at,revision_id) VALUES (?,?,?,?,?,?)')
          .bind(groupId,workspace,group,ctx.now,ctx.now,groupId));
      }
      memberships.push({...membership,targetId:groupId});
      if (!prior) statements.push(db.prepare('INSERT INTO group_members (group_id,member_id,created_at) VALUES (?,?,?)').bind(groupId,id,ctx.now));
    }
  }
  const groupEntries = sourceGroups.map((name,i) => {
    const targetId = byGroup.get(name) ?? createdGroups.get(name);
    return targetId ? {group:i+1,targetId} : {group:i+1,reason:'No importable membership for this group'};
  });
  const census = (items: {reason?:string}[]) => ({input:items.length,carried:items.filter(item => !item.reason).length,reported:items.filter(item => item.reason).length});
  return {statements,report:{people:census(entries),groups:census(groupEntries),groupMemberships:census(memberships),entries,groupEntries,memberships}};
}

export function notionRosterRoutes() {
  const r = new Hono<AppEnvironment>();
  r.use('*',bodyLimit({maxSize:1024*1024+8192,onError:() => {throw new ApiProblem(413,'FILE_TOO_LARGE','Roster limit is 1 MiB.');}}));
  for (const mode of ['preview','apply'] as const) r.post('/'+mode, async c => {
    await requireWorkspaceOwner(featureContext(c));
    if (mode === 'apply') await requireStepUp(c,'owner:transfer',{sendChallenge:false});
    const ctx = featureContext(c);
    const form = await c.req.parseBody(), file = form.file;
    if (!(file instanceof File)) throw new ApiProblem(400,'FILE_REQUIRED','Attach the Notion member CSV.');
    if (file.size > 1024*1024) throw new ApiProblem(413,'FILE_TOO_LARGE','Roster limit is 1 MiB.');
    let text: string;
    try { text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()); }
    catch { throw new ApiProblem(400,'IMPORT_FORMAT_INVALID','The member CSV must be UTF-8.'); }
    const rows = readRoster(text), digest = await requestHash(text);
    const receiptId = ctx.actor.workspaceId + ':notion-roster:' + digest;
    const prior = await ctx.db.prepare("SELECT content_json FROM core_entity_revisions WHERE id=? AND workspace_id=? AND entity_kind='notion-roster'")
      .bind(receiptId,ctx.actor.workspaceId).first<string>('content_json');
    if (prior) return c.json({state:'completed',...JSON.parse(prior)});
    const review = async () => {
      const {report,statements} = await planRoster(ctx,rows);
      const fingerprint = await requestHash({digest,report});
      return {review:{fingerprint,...report},statements};
    };
    if (mode === 'preview') return c.json({state:'preview',...(await review()).review});
    const fingerprint = form.fingerprint;
    if (typeof fingerprint !== 'string') throw new ApiProblem(400,'REVIEW_REQUIRED','Preview the roster first.');
    const result = await commitOperation(ctx,{action:'imports.notion-roster',operationKey:'roster:'+digest,request:{digest,fingerprint},
      authorize:() => requireWorkspaceOwner(ctx),prepare:async () => {
        // All directory reads and the review comparison must still hold at commit.
        const epoch = await ctx.db.prepare('SELECT revision FROM import_native_epoch WHERE id=1').first<number>('revision');
        const {review:receipt,statements} = await review();
        if (receipt.fingerprint !== fingerprint) throw new ApiProblem(409,'REVIEW_CHANGED','Preview the roster again.');
        statements.unshift(mutationGuard(ctx.db,'SELECT COALESCE((SELECT revision FROM import_native_epoch WHERE id=1),0)=?',[epoch ?? 0]));
        statements.push(await identityRevision(ctx,receiptId,'notion-roster',receiptId,receipt));
        return {entity:{kind:'notion-roster',id:receiptId,revisionId:receiptId},value:receipt,statements};
      }});
    return c.json({state:'completed',...result.value});
  });
  return r;
}
