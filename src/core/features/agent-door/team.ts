import type { ManagedMember, TeamAdapter } from '../../../../modules/business-settings/types.ts';
import type { AppBindings } from '../../app/types';
import { TENANT } from '../session/native/store';

/** A signed roster binds existing workspace members only; it never creates people or changes Slate roles. */
export function slateTeam(env: AppBindings): TeamAdapter {
  const db = env.DB;
  const member = (sql: string, value: string) => db.prepare(`SELECT id,status FROM members WHERE workspace_id=${TENANT} AND member_kind='member' AND ${sql}`).bind(value).first<{ id: string; status: string }>();
  return {
    async ownerEmail() { return (await db.prepare(`SELECT email FROM members WHERE workspace_id=${TENANT} AND is_setup_owner=1 AND role='owner' AND status='active'`).first<{ email: string }>())?.email.toLowerCase() ?? null; },
    async prepare({ members, managed }) {
      const rows: ManagedMember[] = [];
      for (const person of members) {
        const prior = managed.find(row => row.businessId === person.id);
        const native = prior?.operatorId ? await member('id=?', prior.operatorId) : await member('lower(email)=?', person.email.toLowerCase());
        rows.push({ email: person.email, operatorId: native?.id ?? null, invite: person.invite, state: native?.status === 'active' ? 'active' : native ? 'inactive' : 'invited' });
      }
      for (const prior of managed) if (!members.some(person => person.id === prior.businessId || person.email === prior.email)) rows.push({ ...prior, state: 'inactive' });
      return { statements: [], rows, async afterCommit() {} };
    },
  };
}
