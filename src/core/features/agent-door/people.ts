import { ToolRefusal, type PeopleAdapter, type Person } from '../../../../modules/agent-door/index.ts';
import type { AppBindings, AuthenticatedMember } from '../../app/types';
import type { RuntimeConfig } from '../../platform/config/runtime';
import { createSessionService, sessionOptions } from '../session/service';
import { TENANT } from '../session/native/store';
import { nativeSamlPolicy } from '../session/saml/policy';

/** Slate has owners and members, not Base operators: workspace members (not guests) whom SSO lets sign in are the door's people. The
 * setup owner is the Business owner; signed team ids bind to members through the Business managed ledger. */
export function slatePeople(env: AppBindings, config: RuntimeConfig): PeopleAdapter {
  const read = async (id: string): Promise<Person | null> => {
    // Enforced SAML SSO bars a member who could not sign in to the app from sponsoring an agent too.
    const row = await env.DB.prepare(`SELECT m.id,m.email,m.display_name AS name,m.role,m.status,m.member_kind,${nativeSamlPolicy('m')} AS sso_clear FROM members m WHERE m.id=? AND m.workspace_id=${TENANT}`).bind(id).first<{ id: string; email: string; name: string; role: string; status: string; member_kind: string; sso_clear: number }>();
    return row ? { id: row.id, email: row.email.toLowerCase(), name: row.name, role: row.role, active: row.status === 'active' && row.member_kind === 'member' && !!row.sso_clear } : null;
  };
  const owner = () => env.DB.prepare(`SELECT id FROM members WHERE workspace_id=${TENANT} AND is_setup_owner=1 AND role='owner' AND status='active'`).first<{ id: string }>();
  const ownerId = async () => (await env.DB.prepare('SELECT owner_id FROM bs_settings WHERE singleton=1').first<{ owner_id: string | null }>())?.owner_id ?? null;
  // Only a positively running Business keeps Business authority: no settings row is a stop.
  const stopped = async () => !await env.DB.prepare('SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0').first();
  return {
    person: read,
    businessStopped: stopped,
    // The subject mapping outlives a stop, so signed policy naming Business people is still adopted and Pause applies.
    async sponsor({ sub }) {
      if (await ownerId() === sub) { const person = await owner(); return person ? read(person.id) : null; }
      const binding = await env.DB.prepare("SELECT operator_id FROM bs_team WHERE business_id=? AND state<>'conflict'").bind(sub).first<{ operator_id: string | null }>();
      return binding?.operator_id ? read(binding.operator_id) : null;
    },
    async businessMember(person) {
      if (await stopped()) return null;
      const id = await ownerId();
      if (id && (await owner())?.id === person.id) return { id, role: 'owner' };
      const row = await env.DB.prepare("SELECT business_id,business_role FROM bs_team WHERE operator_id=? AND state<>'conflict' AND business_id IS NOT NULL").bind(person.id).first<{ business_id: string; business_role: string }>();
      return row ? { id: row.business_id, role: row.business_role === 'admin' ? 'editor' : null } : null;
    },
    async session(request) {
      const member = await createSessionService(env.DB, sessionOptions(config)).authenticate(request);
      const person = member ? await read(member.id) : null;
      return person?.active ? person : null;
    },
  };
}

/** The sponsor as Slate's own services see a signed-in member. */
export async function nativeMember(db: D1Database, id: string): Promise<AuthenticatedMember> {
  const row = await db.prepare(`SELECT m.id,m.workspace_id AS workspaceId,w.name AS workspaceName,m.email,m.display_name AS displayName,m.initials,m.role FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.id=? AND m.workspace_id=${TENANT} AND m.status='active' AND m.member_kind='member' AND ${nativeSamlPolicy('m')}`).bind(id).first<AuthenticatedMember>();
  if (!row) throw new ToolRefusal('sponsor_unavailable');
  return row;
}
