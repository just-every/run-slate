import type { RuntimeConfig } from "../platform/config/runtime";

// Base's Lobby (src/base/runtime/lobby.ts, a byte-exact copy) tells a claimed
// installation's owners they can run `rer signin` from the project folder.
const RER_SIGNIN_HINT = /<p class="credit">Owners can also run <code>rer signin<\/code>[^<]*<\/p>/;
const LOCAL_OWNER_HINT = /(\bhref="\/signin)\?login_hint=[^"]*"/;

/**
 * On Managed hosting (RER's mail relay) the customer has no project folder or
 * Cloudflare account to run `rer signin` with, so the Lobby drops that line;
 * the company guide, when available, uses the same lobby link styling.
 */
export async function managedLobby(lobby: Response, config: RuntimeConfig, companyInstallation: boolean, customerGuide?: string): Promise<Response> {
  if ((!companyInstallation && !customerGuide && config.mailProvider !== "rer") || !lobby.body || !lobby.headers.get("content-type")?.startsWith("text/html")) return lobby;
  let html = await lobby.text();
  if (config.mailProvider === "rer") html = html.replace(RER_SIGNIN_HINT, "");
  if (companyInstallation || customerGuide) html = html.replace(LOCAL_OWNER_HINT, '$1"');
  if (customerGuide && lobby.status === 200) {
    html = html.replace('<a class="btn"', `<p class="credit"><a href="${customerGuide}">Read the customer guide</a></p><a class="btn"`);
  }
  return new Response(html, { status: lobby.status, headers: lobby.headers });
}
