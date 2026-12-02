import { Hono } from 'hono';
import { AuthError, normalizeEmail } from '../../../../../modules/operator-auth/index.mjs';
import { importDatabaseBudget, maximumImportBatchValueBytes } from '../request-budget';
import { personalContainersForMembers } from '../../workspace/personal';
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

function acceptedEmail(raw: string): string | null {
  try { return normalizeEmail(raw); }
  catch (cause) {
    if (cause instanceof AuthError && cause.code === 'invalid_email') return null;
    throw cause;
  }
}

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
        role: role.toLowerCase(), groups: groups.split(',').map(group => group.trim()).filter(Boolean) };
    });
  } catch (cause) {
    if (cause instanceof ImportError) throw new ApiProblem(400, cause.code, cause.message);
    throw cause;
  }
}

// A mailbox or historical mapping with two possible identities is never a match.
function indexIdentity<T>(index: Map<string,T|null>, key: string, value: T) {
  index.set(key, index.has(key) && index.get(key) !== value ? null : value);
}

const rosterScope = "workspace_id=? AND entity_kind='notion-roster'";

async function planRoster(ctx: FeatureContext, rows: SourcePerson[], digest: string) {
  const workspace = ctx.actor.workspaceId;
  const db = ctx.db;
  const [people, groups, links, history] = await Promise.all([
    db.prepare('SELECT id,email,display_name AS name,role,status,member_kind AS kind FROM members WHERE workspace_id=?').bind(workspace).all<NativePerson>(),
    db.prepare('SELECT id,name FROM groups WHERE workspace_id=?').bind(workspace).all<{id:string;name:string}>(),
    db.prepare('SELECT gm.group_id,gm.member_id FROM group_members gm JOIN groups g ON g.id=gm.group_id JOIN members m ON m.id=gm.member_id AND m.workspace_id=g.workspace_id WHERE g.workspace_id=?').bind(workspace).all<{group_id:string;member_id:string}>(),
    db.prepare(`SELECT DISTINCT e.value ->> '$.sourceId' AS sourceId,e.value ->> '$.targetId' AS targetId
      FROM (SELECT content_json FROM core_entity_revisions WHERE ${rosterScope}) r, json_each(r.content_json,'$.entries') e
      WHERE e.value ->> '$.targetId' IS NOT NULL`).bind(workspace).all<{sourceId:string;targetId:string}>(),
  ]);
  const priorTarget = new Map<string,string|null>(), priorSource = new Map<string,string|null>();
  for (const {sourceId,targetId} of history.results) {
    indexIdentity(priorTarget,sourceId,targetId);
    indexIdentity(priorSource,targetId,sourceId);
  }
  const byId = new Map(people.results.map(p => [p.id,p]));
  const byEmail = new Map<string,NativePerson|null>();
  for (const person of people.results) indexIdentity(byEmail,person.email.toLowerCase(),person);
  const byGroup = new Map(groups.results.map(g => [g.name,g.id]));
  const existingLinks = new Set(links.results.map(l => JSON.stringify([l.group_id,l.member_id])));
  const sourceGroups = [...new Set(rows.flatMap(person => person.groups))];
  const groupNumber = new Map(sourceGroups.map((name,index) => [name,index+1]));
  const createdGroups = new Map<string,string>();
  const newPeople: {id:string;email:string;name:string;initials:string;role:string}[] = [];
  const newLinks: {group:string;member:string}[] = [];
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
    const boundId = priorTarget.get(sourceId);
    const bySource = byId.get(boundId ?? nativeId), byMailbox = byEmail.get(email);
    const existing = bySource ?? byMailbox;
    const role = person.role === 'workspace owner' ? 'owner' : 'member';
    let reason: string | undefined;
    if (!uuid.test(sourceId) || !name || name.length > 200 || acceptedEmail(email) === null)
      reason = 'Invalid user ID, name or email';
    else if (conflicts.has('id:'+sourceId) || conflicts.has('email:'+email)) reason = 'Conflicting identity rows in roster';
    else if (seen.has(sourceId)) reason = 'Duplicate roster row';
    else if (person.role === 'guest') reason = 'Guest page grants are absent from the member CSV';
    else if (!['member','workspace owner'].includes(person.role)) reason = 'Source role has no equivalent Slate role';
    else if (byMailbox === null || boundId === null || (boundId && !bySource))
      reason = 'Existing Slate identity is missing or ambiguous';
    else if (existing && (
      (existing.id.startsWith(workspace + ':notion:') && existing.id !== nativeId) ||
      (priorSource.has(existing.id) && priorSource.get(existing.id) !== sourceId)
    ))
      reason = 'Existing Slate member has a different Notion user ID';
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
    if (!existing) newPeople.push({id,email,name,initials:personInitials(name,email),role});

    const seenGroups = new Set<string>();
    for (const group of names) {
      const membership = {...source, group:groupNumber.get(group)};
      if (seenGroups.has(group)) {
        memberships.push({...membership,reason:'Duplicate group entry on roster row'});
        continue;
      }
      seenGroups.add(group);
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
        groupId = workspace + ':notion-group:' + await requestHash({digest,group});
        createdGroups.set(group,groupId);
      }
      memberships.push({...membership,targetId:groupId});
      if (!prior) newLinks.push({group:groupId,member:id});
    }
  }
  const statements: D1PreparedStatement[] = [];
  if (newPeople.length) {
    statements.push(db.prepare(`INSERT INTO members (id,workspace_id,email,display_name,initials,role,member_kind,status,created_at,updated_at)
      SELECT value->>'$.id',?,value->>'$.email',value->>'$.name',value->>'$.initials',value->>'$.role','member','active',?,? FROM json_each(?)`)
      .bind(workspace,ctx.now,ctx.now,JSON.stringify(newPeople)));
    statements.push(...personalContainersForMembers(db,workspace,newPeople.map(p=>p.id),ctx.now));
  }
  if (createdGroups.size) {
    statements.push(db.prepare(`INSERT INTO groups (id,workspace_id,name,created_at,updated_at,revision_id)
      SELECT value,?,key,?,?,value FROM json_each(?)`).bind(workspace,ctx.now,ctx.now,JSON.stringify(Object.fromEntries(createdGroups))));
  }
  if (newLinks.length) {
    statements.push(db.prepare(`INSERT INTO group_members (group_id,member_id,created_at)
      SELECT value->>'$.group',value->>'$.member',? FROM json_each(?)`).bind(ctx.now,JSON.stringify(newLinks)));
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
    const budget = importDatabaseBudget(ctx.db);
    ctx.db = budget.database;
    const storedReceipt = async () => {
      const json = await ctx.db.prepare(`SELECT content_json FROM core_entity_revisions WHERE id=? AND ${rosterScope}`)
        .bind(receiptId,ctx.actor.workspaceId).first<string>('content_json');
      if (!json) return null;
      const receipt = JSON.parse(json);
      if (!receipt.fingerprint) throw new ApiProblem(409,'RECEIPT_UNAVAILABLE','The original roster receipt is no longer available.');
      return receipt;
    };
    const prior = await storedReceipt();
    const fingerprint = form.fingerprint;
    if (mode === 'apply' && typeof fingerprint !== 'string')
      throw new ApiProblem(400,'REVIEW_REQUIRED','Preview the roster first.');
    if (prior) {
      if (mode === 'apply' && fingerprint !== prior.fingerprint)
        throw new ApiProblem(409,'REVIEW_CHANGED','Preview the roster again.');
      return c.json({state:'completed',...prior});
    }
    const review = async () => {
      try {
        const {report,statements} = await planRoster(ctx,rows,digest);
        const receipt = {fingerprint:await requestHash({digest,report}),...report};
        statements.push(await identityRevision(ctx,receiptId,'notion-roster',receiptId,receipt));
        // Leave room for the fixed-size operation receipt, activity and commit guards.
        if (budget.batchValueBytes(statements) + 4096 <= maximumImportBatchValueBytes)
          return {review:receipt,statements};
      } catch (cause) {
        if (!(cause instanceof ApiProblem && cause.code === 'IMPORT_STATEMENT_LIMIT')) throw cause;
      }
      throw new ApiProblem(413,'ROSTER_TRANSACTION_LIMIT','The reviewed roster exceeds the atomic database limit. Preview smaller rosters.',
        {people:rows.length,groupMemberships:rows.reduce((sum,p)=>sum+p.groups.length,0)});
    };
    if (mode === 'preview') return c.json({state:'preview',...(await review()).review});
    await commitOperation(ctx,{action:'imports.notion-roster',operationKey:'roster:'+digest,request:{digest,fingerprint},
      authorize:() => requireWorkspaceOwner(ctx),prepare:async () => {
        // All directory reads and the review comparison must still hold at commit.
        // A receipt may bind an existing account without changing any native directory row.
        const fence = `SELECT (SELECT revision FROM import_native_epoch WHERE id=1) AS epoch,
          (SELECT count(*) FROM core_entity_revisions WHERE ${rosterScope}) AS receipts`;
        const before = await ctx.db.prepare(fence).bind(ctx.actor.workspaceId).first<{epoch:number|null;receipts:number}>();
        if (!before) throw new Error('Missing roster review fence');
        const {review:receipt,statements} = await review();
        if (receipt.fingerprint !== fingerprint) throw new ApiProblem(409,'REVIEW_CHANGED','Preview the roster again.');
        statements.unshift(mutationGuard(ctx.db,`SELECT epoch IS ? AND receipts=? FROM (${fence})`,
          [before.epoch,before.receipts,ctx.actor.workspaceId]));
        return {entity:{kind:'notion-roster',id:receiptId,revisionId:receiptId},value:{receiptId},statements};
      }});
    const saved = await storedReceipt();
    if (!saved) throw new ApiProblem(409,'RECEIPT_UNAVAILABLE','The committed roster receipt is unavailable.');
    return c.json({state:'completed',...saved});
  });
  return r;
}
