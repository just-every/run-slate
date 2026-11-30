import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { validateConfiguration } from '../scripts/operations-config.mjs';

test('local deployment validation names missing mail provider and selected key', () => {
  assert.throws(() => validateConfiguration({}), error => error.message.includes('MAIL_PROVIDER') && error.message.includes('MAIL_API_KEY'));
  const configured = {
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-only-account-token',
    SLATE_SETUP_OWNER_EMAIL: 'owner@example.test', MAIL_PROVIDER: 'resend',
    MAIL_FROM: 'slate@example.test', SLATE_SESSION_SECRET: 'test-only-session-material-with-32-bytes',
    MAIL_API_KEY: 'test-only-provider-material',
  };
  assert.doesNotThrow(() => validateConfiguration(configured));
  assert.throws(() => validateConfiguration({ ...configured, MAIL_PROVIDER: 'development' }), /MAIL_PROVIDER/);
  assert.throws(() => validateConfiguration({ ...configured, MAIL_API_KEY: '' }), /MAIL_API_KEY/);
});

test('operation checker rejects missing scripts for pnpm run and pnpm shorthand', async () => {
  const { checkOperationCommands } = await import('../scripts/check-operation-commands.mjs');
  const { default: os } = await import('node:os');
  const { default: path } = await import('node:path');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'slate-command-check-'));
  try {
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ scripts: { verify: 'node verify.mjs' } }));
    const descriptor = argv => ({ commands: { check: { argv } } });
    assert.equal(checkOperationCommands(directory, descriptor(['pnpm', 'run', 'verify'])), true);
    assert.equal(checkOperationCommands(directory, descriptor(['pnpm', 'verify'])), true);
    assert.throws(() => checkOperationCommands(directory, descriptor(['pnpm', 'run', 'absent'])), /Missing package command/);
    assert.throws(() => checkOperationCommands(directory, descriptor(['pnpm', 'absent'])), /Missing package command/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
