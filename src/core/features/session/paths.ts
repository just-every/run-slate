import { SAML_PATHS } from './saml/types';
/** Native and incumbent authentication paths shared by dispatch and route owners. */
export const PROVIDER_ID = 'identity';
export const PROVIDER_START = `/auth/oidc/${PROVIDER_ID}/start`;
export const PROVIDER_CALLBACK = '/api/auth/identity/callback';
export const LOCAL_SETUP_PATH = '/auth/setup-complete';
/** Base's owner sign-in link; Slate answers it only on a Managed preview (preview-owner-signin.ts). */
export const OWNER_SIGNIN_PATH = '/auth/owner-signin';
/** rer's member door (`rer signin --as`), answered by member-signin.ts. */
export const MEMBER_SIGNIN_PATH = '/auth/member-signin';
export const BASE_AUTH_PATHS = new Set(["/auth/bootstrap", "/auth/confirm", "/auth/step-up", PROVIDER_START, PROVIDER_CALLBACK]);
export const SESSION_AUTH_PATHS = new Set([...BASE_AUTH_PATHS, ...SAML_PATHS, LOCAL_SETUP_PATH, OWNER_SIGNIN_PATH, MEMBER_SIGNIN_PATH, "/auth/owner-claim", "/auth/signout"]);
