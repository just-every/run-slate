import { validToken } from '../../../../modules/operator-auth/crypto.mjs';
import { requirePost } from '../../../../modules/operator-auth/http.mjs';
import { readInput } from '../../../../modules/operator-auth/input.mjs';
import { confirmationResponse } from '../../../../modules/operator-auth/identity/email-link/confirmation.mjs';
import { mutationGuard } from '../../app/operations';
import type { AppBindings } from '../../app/types';
import type { RuntimeConfig } from '../../platform/config/runtime';
import { createUlid } from '../../shared/ulid';
import { slateSessions } from './auth';
import { MEMBER_SIGNIN_PATH } from './paths';
import { TENANT } from './native/store';
import { nativeSamlPolicy } from './saml/policy';

/** The reserved address of the member account `rer signin --as operator` signs agents in as. */
export const OPERATOR_EMAIL = 'operator@rer.invalid';
const MEMBER_SIGNIN_SECONDS = 900;

/** rer stores only this digest of the link token (rer's modules/deploy-kit/member-signin.mjs). */
export async function memberSigninDigest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`member-signin\0${token}`));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A live grant is unconsumed, unexpired and never runs longer than 15 minutes from
 * now (a minute of slack for rer's clock), in an installation whose owner has
 * claimed it and that does not require SAML of its full members. It names an active
 * full member (never an owner or guest), or the operator address while no member holds it.
 */
const MEMBER = `m.workspace_id=${TENANT} AND lower(m.email)=g.email`;
const LIVE = `g.token_hash=? AND g.consumed_at IS NULL AND g.expires_at>? AND g.expires_at<=?
  AND EXISTS(SELECT 1 FROM members o WHERE o.workspace_id=${TENANT} AND o.role='owner' AND o.status='active')
  AND NOT EXISTS(SELECT 1 FROM saml_provider_config sc WHERE sc.workspace_id=${TENANT} AND sc.enabled=1 AND sc.enforced=1)
  AND (EXISTS(SELECT 1 FROM members m WHERE ${MEMBER} AND m.role='member' AND m.member_kind='member' AND m.status='active')
    OR (g.email='${OPERATOR_EMAIL}' AND NOT EXISTS(SELECT 1 FROM members m WHERE ${MEMBER})))`;
const live = async (token: string, now: number) => [await memberSigninDigest(token), now, now + (MEMBER_SIGNIN_SECONDS + 60) * 1000] as const;
const signIn = () => new Response(null, { status: 303, headers: { Location: '/signin', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });

/**
 * rer's member door (`rer signin --as operator|EMAIL`). Slate keys its own email
 * links, so rer cannot write one; with the deployment's Cloudflare credentials it
 * writes one single-use grant naming an email into `oa_member_signins` instead.
 * GET shows the confirmation and writes nothing; its POST adds the operator's
 * member account on first use, consumes the grant and issues that member's native
 * session at /app in one batch. Any grant that cannot be used goes to sign-in.
 */
export async function memberSignIn(request: Request, env: AppBindings, config: RuntimeConfig, branding: { productName: string; accentColor: string; signInPath: string; theme: string }): Promise<Response> {
  const db = env.DB;
  if (request.method === 'GET' || request.method === 'HEAD') {
    const token = new URL(request.url).searchParams.get('token');
    if (!validToken(token)) return signIn();
    const now = Date.now();
    const grant = await db.prepare(`SELECT g.expires_at AS expiresAt FROM oa_member_signins g WHERE ${LIVE}`).bind(...await live(token!, now)).first<{ expiresAt: number }>();
    if (!grant) return signIn();
    return confirmationResponse({ branding, preview: { kind: 'magic', expiresInMinutes: Math.max(1, Math.ceil((grant.expiresAt - now) / 60000)) }, token, method: request.method, action: MEMBER_SIGNIN_PATH });
  }
  requirePost(request, { origin: new URL(config.appUrl!).origin, local: config.localDevelopment });
  let token: unknown;
  try { token = (await readInput(request)).token; } catch { token = undefined; }
  if (typeof token !== 'string' || !validToken(token)) return signIn();
  const now = Date.now(), args = await live(token, now);
  const grant = await db.prepare(`SELECT g.email FROM oa_member_signins g WHERE ${LIVE}`).bind(...args).first<{ email: string }>();
  if (!grant) return signIn();
  const at = new Date(now).toISOString();
  // The operator's account: a full member like an accepted invitation's (its personal space follows on first use).
  if (grant.email === OPERATOR_EMAIL) {
    await db.prepare(`INSERT INTO members (id,workspace_id,email,display_name,initials,role,member_kind,status,is_setup_owner,created_at,updated_at)
      SELECT ?,${TENANT},?,'rer operator','RO','member','member','active',0,?,? WHERE EXISTS(SELECT 1 FROM oa_member_signins g WHERE ${LIVE})
        AND NOT EXISTS(SELECT 1 FROM members m WHERE m.workspace_id=${TENANT} AND lower(m.email)=?)`)
      .bind(createUlid(), OPERATOR_EMAIL, at, at, ...args, OPERATOR_EMAIL).run();
  }
  const store = slateSessions(db, config), person = await store.member("lower(email)=? AND role='member' AND member_kind='member' AND status='active'", grant.email);
  if (!person) return signIn();
  // One transaction: the grant is still live for this member, is consumed, and the
  // session is issued; a reused, expired or raced grant issues nothing.
  const completed = await store.issue({ person, kind: 'native', now, returnTo: '/app', freshProof: true, statements: [
    mutationGuard(db, `SELECT ${nativeSamlPolicy('m', false)} FROM members m WHERE m.id=?`, [person.id]),
    mutationGuard(db, `SELECT EXISTS(SELECT 1 FROM oa_member_signins g JOIN members m ON ${MEMBER} WHERE ${LIVE} AND m.id=?)`, [...args, person.id]),
    db.prepare('UPDATE oa_member_signins SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL').bind(now, args[0]),
  ] });
  if (!completed) return signIn();
  return new Response(null, { status: 303, headers: { Location: completed.returnTo, 'Set-Cookie': completed.cookie, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}
