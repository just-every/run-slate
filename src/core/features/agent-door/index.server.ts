import { createAgentDoor, type AgentDoorOptions, type Trust } from '../../../../modules/agent-door/index.ts';
import { createBusinessSettings } from '../../../../modules/business-settings/index.ts';
import type { AppBindings } from '../../app/types';
import { runtimeConfigFor, assertStoredConfiguration, configurationFailureResponse } from '../../app/runtime-gate';
import { TENANT } from '../session/native/store';
import { slatePeople } from './people';
import { slateTools } from './tools';
import { slateTeam } from './team';

export const capabilities = ['tools', 'policy', 'pause', 'audit', 'idempotency'] as const;
// Mirrors agent-surface.json's notTools.
export const notTools: NonNullable<AgentDoorOptions['notTools']> = [{"clauses": ["HOME-001", "HOME-002", "HOME-003", "WORK-013", "AGENT-002", "MAIL-001", "API-003"], "reason": "installation"}, {"clauses": ["DOCS-001", "WORK-012", "WORK-014", "PAGE-010", "PAGE-011", "BLOCK-003", "BLOCK-004", "NAV-004", "NAV-006", "SAVE-001", "SAVE-002"], "reason": "screen"}, {"clauses": ["COLLAB-002", "CARD-002", "SAVE-004", "MOBILE-001", "MOBILE-002", "MOBILE-003", "MOBILE-004"], "reason": "device"}, {"clauses": ["IMP-001", "IMP-002", "IMP-003", "IMP-004", "IMP-005", "IMP-006", "IMP-007", "IMP-008", "IMP-009", "IMP-010", "IMP-011", "IMP-012", "IMP-013", "IMP-014", "IMP-015", "IMP-016"], "reason": "import-door"}, {"clauses": ["API-005"], "reason": "connector"}] as const;
const doorPaths = /^\/(?:mcp(?:\/|$)|agents(?:\/|$)|api\/rer\/|\.well-known\/oauth-protected-resource|rer-business)/;

function trust(env: AppBindings, origin: string): Trust | null {
  const issuer = env.RER_OWNER_CLAIM_ISSUER, installationId = env.RER_OWNER_CLAIM_INSTALLATION_ID, keys = env.RER_OWNER_CLAIM_PUBLIC_KEYS;
  if (!issuer && !installationId && !keys) return null;
  if (!issuer || !installationId || !keys) throw new Error('Incomplete agent door trust');
  return { issuer, installationId, appOrigin: origin, publicKeys: JSON.parse(keys) };
}

/** Called before app routing; only door paths construct the runtime. Signed Business settings first, then the door,
 * both on the installation's owner-claim key ring. */
export async function agentDoorResponse(request: Request, env: AppBindings): Promise<Response | null> {
  const url = new URL(request.url);
  if (!doorPaths.test(url.pathname)) return null;
  let config;
  try { config = runtimeConfigFor(env, url.hostname); await assertStoredConfiguration(env); }
  catch (cause) { return configurationFailureResponse(cause); }
  const origin = new URL(config.appUrl!).origin, ring = trust(env, origin);
  const owner = await env.DB.prepare(`SELECT email FROM members WHERE workspace_id=${TENANT} AND is_setup_owner=1 AND role='owner' AND status='active'`).first<{ email: string }>();
  const settings = createBusinessSettings({ db: env.DB, business: { settings: 1, values: ['display_name'], team: { roles: { admin: 'admin', member: 'member' } } }, team: slateTeam(env),
    trust: ring ? { v: 1, issuer: ring.issuer, audience: ring.appOrigin, subject: ring.installationId, email: owner?.email.toLowerCase(), keys: ring.publicKeys } : null });
  const business = await settings.handle(request);
  if (business) return business;
  return createAgentDoor({ seed: 'slate', name: 'Slate', specialist: 'wiki curator', db: env.DB, origin, trust: ring,
    capabilities, people: slatePeople(env, config), tools: slateTools(env), resources: [], notTools }).handle(request);
}
