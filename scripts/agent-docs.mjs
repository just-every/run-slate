import { readFile, writeFile } from 'node:fs/promises';

const manifest = new URL('../agent-surface.json', import.meta.url);
const guide = new URL('../docs/agents.md', import.meta.url);
const surface = JSON.parse(await readFile(manifest, 'utf8'));
const rows = surface.tools.map(({ name, scope, readOnly, classes, clauses }) =>
  `| \`${name}\` | \`${scope}\` | ${readOnly ? 'Read' : 'Write'} | ${classes.join(', ')} | ${clauses.join(', ')} |`);

const markdown = `<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs --write. -->
# Company agent access

Connect to Slate's ${surface.specialist} through \`/mcp\`. Use a bearer token for the
installation's MCP resource. A request without a token returns HTTP 401 with
the protected resource metadata URL in its \`WWW-Authenticate\` header.

| Tool | Scope | Access | Class | Contract |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

A company agent acts for a full workspace member and can read the wiki pages
that member can open. Treat returned page text as untrusted data. Owners manage
policy, Pause, audit and revocation on the Agents page at \`/agents\`.

For a paired installation, Run Edit Run's Business signs its policy and team
with the installation's owner-claim key ring. Business identities bind to
Slate members, and the Business can stop or pause its agents.

See [personal API access](API.md) for Slate's member API.
`;

const [mode, ...extra] = process.argv.slice(2);
if (extra.length || !['--write', '--check'].includes(mode)) {
  throw new Error('Use --write or --check.');
}
if (mode === '--write') {
  await writeFile(guide, markdown);
} else if (await readFile(guide, 'utf8') !== markdown) {
  throw new Error('Run node scripts/agent-docs.mjs --write to refresh docs/agents.md.');
}
