/** The conformance owner signs in the way a hosted Slate's owner does: the signed claim at Slate's own
 * /auth/owner-claim (src/core/features/session/owner-claim.ts), which creates the workspace and a native session. */
export default function initializeOwner({ request, origin, claim, displayName }) {
  return request(origin + '/auth/owner-claim', { method: 'POST', redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: claim.token, displayName }) })
}
