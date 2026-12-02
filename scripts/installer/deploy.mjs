import { readFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { privateDirectory, writePrivateFile } from '@runeditrun/rer/private-files';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { identityProviderOrigin } from './settings.mjs';
import { missing, invalid } from '@runeditrun/rer/errors';
// Native provider selection; execution and resource custody remain Base-owned.
// Mail reads the unprefixed names Run Edit Run's mail settings use: MAIL_PROVIDER, MAIL_FROM, MAIL_RELAY_URL, MAIL_API_KEY.
// Mail is off when the deployment says so in words: MAIL_PROVIDER set to `none` (rer's mail-off deploy).
// Nothing is sent then; the owner signs in with `rer signin`.
// With no mail setting at all, mail is rer's to decide: from a computer connected to a Run Edit Run Business it asks the
// Business for its relay sender; otherwise it deploys with mail off. The declaration this hook deploys lists the relay's
// four settings as Base's template does, so rer can bind either.
const mailOffRefusal = 'MAIL_PROVIDER=none turns outbound email off; do not combine it with MAIL_FROM, MAIL_API_KEY or MAIL_RELAY_URL.';
const mailNames = ['MAIL_PROVIDER', 'MAIL_FROM', 'MAIL_API_KEY', 'MAIL_RELAY_URL'];
export const deploy = lifecycle => Object.assign(async context => {
  const chosen = mailNames.some(name => process.env[name]?.trim());
  const provider = process.env.MAIL_PROVIDER?.trim() || undefined, off = provider === 'none';
  const sender = off ? undefined : process.env.MAIL_FROM?.trim();
  if (chosen && off) {
    if (['MAIL_FROM', 'MAIL_API_KEY', 'MAIL_RELAY_URL'].some(name => process.env[name]?.trim())) throw invalid(mailOffRefusal);
  } else if (chosen) {
    if (!provider || !sender) throw missing('MAIL_PROVIDER and MAIL_FROM are required; see OPERATIONS.md.');
    if (!['rer', 'resend', 'sendgrid'].includes(provider) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender)) throw invalid('Declare a supported native mail provider and sender.');
    if (!process.env.MAIL_API_KEY?.trim()) throw missing('MAIL_API_KEY is required for the selected hosted mail provider.');
  }
  let relayUrl = '';
  if (provider === 'rer') {
    let relay;
    try { relay = new URL(process.env.MAIL_RELAY_URL); } catch { throw invalid('RER mail requires a valid MAIL_RELAY_URL.'); }
    if (relay.protocol !== 'https:' || relay.username || relay.password || relay.search || relay.hash) throw invalid('MAIL_RELAY_URL must be an HTTPS URL without credentials, query or fragment.');
    relayUrl = relay.href;
  }
  const declaration = JSON.parse(await readFile(join(context.root, 'deploy.json'), 'utf8'));
  declaration.vars.IDENTITY_PROVIDER = identityProviderOrigin(process.env.SLATE_IDENTITY_PROVIDER);
  // A chosen provider is a public variable of this deployment (wrangler.jsonc declares it). With none chosen, rer binds the
  // relay's settings or MAIL_PROVIDER=none as the declared optional settings.
  if (chosen) {
    declaration.vars.MAIL_PROVIDER = provider;
    declaration.vars.MAIL_RELAY_URL = relayUrl;
  } else {
    for (const binding of mailNames) if (!declaration.secrets.some(item => item.binding === binding)) declaration.secrets.push({ binding, environment: binding, optional: true });
  }
  // The app's name in mail (sender name and subject); blank keeps Slate.
  declaration.vars.APP_NAME = process.env.SLATE_APP_NAME?.trim() ?? '';
  const directory = await privateDirectory(context.root, ['.seed', 'installer']);
  const path = join(directory, 'owner-deploy.json');
  await writePrivateFile(path, JSON.stringify(declaration) + '\n');
  try { return await ownerDeploy(relative(context.root, path), lifecycle)(context); }
  finally { await rm(path, { force: true }); }
  // The kit runs inside this hook (mail, owner and health), so rer does not judge mail before it.
}, { declaration: 'deploy.json', managesHostedOwner: true });
