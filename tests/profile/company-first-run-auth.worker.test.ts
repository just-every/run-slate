import { createExecutionContext, env } from 'cloudflare:test';
import { expect, test, vi } from 'vitest';
import { createApi } from '../../src/core/app/hono';
import { handleApplicationRequest } from '../../src/core/app/request-handler';
import type { AppBindings } from '../../src/core/app/types';
import { bootstrapOwner } from '../../src/core/features/workspace/bootstrap';
import { companyContent } from '../../src/core/features/workspace/company-first-run';
import { sessionDigest } from '../../src/core/platform/auth/token';
import { readRuntimeConfig } from '../../src/core/platform/config/runtime';
import { resetDeployment } from '../e2e/setup/reset-deployment';

vi.mock('../../src/first-run.json', () => ({ default: {
  content: { name: 'Harborlight Bicycle Repair', about: 'We repair commuter bicycles.', email: 'contact@harborlight.example', publicGuide: true },
} }));

test('an unclaimed company installation sends an owner sign-in and applies its content only after proof', async () => {
  await resetDeployment();
  const bindings: AppBindings = { ...env, PUBLIC_PAGE_HOST: new URL(env.APP_URL!).host };
  const origin = bindings.APP_URL!;
  const app = createApi();
  let link: URL | undefined;
  const mail = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request from company sign-in test');
    const message = JSON.parse(String(init?.body));
    link = new URL(message.text.match(/https:\/\/[^\s]+/)?.[0]);
    return Response.json({ id: 'accepted-test-mail' });
  });
  try {
    const request = await app.fetch(new Request(origin + '/api/auth/magic', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: bindings.SETUP_OWNER_EMAIL }),
    }), bindings);
    expect(request.status).toBe(200);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM pages').first('n')).toBe(0);
    expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first('n')).toBe(0);
    const preview = await app.fetch(new Request(link!), bindings);
    expect(preview.status).toBe(200);
    expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM pages').first('n')).toBe(0);
    const confirmed = await app.fetch(new Request(origin + '/auth/confirm', {
      method: 'POST', headers: { Origin: origin },
      body: new URLSearchParams({ token: link!.searchParams.get('token')! }),
    }), bindings);
    expect(confirmed.status).toBe(303);
    expect(confirmed.headers.get('location')).toBe('/app');
    expect(await bindings.DB.prepare('SELECT name, first_run_completed_at FROM workspaces').first()).toEqual({
      name: 'Harborlight Bicycle Repair', first_run_completed_at: expect.any(String),
    });
    expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM public_exposures').first('n')).toBe(1);
  } finally {
    mail.mockRestore();
  }
});

test('a signed-out company customer can open the local guide without receiving the owner mailbox', async () => {
  await resetDeployment();
  const bindings: AppBindings = {
    ...env, APP_URL: 'http://127.0.0.1:8787', PUBLIC_PAGE_HOST: '127.0.0.1:8787',
    LOCAL_DEVELOPMENT: 'true', MAIL_PROVIDER: 'development', SETUP_OWNER_EMAIL: 'contact@harborlight.example',
  };
  expect(await bootstrapOwner(bindings.DB, readRuntimeConfig(bindings, true), bindings.SETUP_OWNER_EMAIL!, undefined, undefined, companyContent)).toBe(true);
  const lobby = await handleApplicationRequest(new Request(bindings.APP_URL!), bindings, createExecutionContext());
  expect(lobby.status).toBe(200);
  const html = await lobby.text();
  expect(html.includes('href="/p/customer-guide"')).toBe(true);
  expect(html.includes('login_hint=')).toBe(false);
  const guide = await handleApplicationRequest(new Request(bindings.APP_URL! + '/p/customer-guide'), bindings, createExecutionContext());
  expect(guide.status).toBe(200);
  expect(guide.headers.get('x-robots-tag')).toBe('noindex,nofollow');
  const body = await guide.text();
  expect(body.includes('We repair commuter bicycles.')).toBe(true);
  expect(body.includes(bindings.SETUP_OWNER_EMAIL!)).toBe(false);
});

test('the lobby uses the stored guide after the setup answers change', async () => {
  await resetDeployment();
  const bindings: AppBindings = { ...env, PUBLIC_PAGE_HOST: new URL(env.APP_URL!).host };
  const config = readRuntimeConfig(bindings, false);
  expect(await bootstrapOwner(bindings.DB, config, config.setupOwnerEmail!, undefined, undefined, companyContent)).toBe(true);
  try {
    companyContent!.publicGuide = false;
    const response = await handleApplicationRequest(new Request(bindings.APP_URL!), bindings, createExecutionContext());
    expect((await response.text()).includes('href="/p/customer-guide"')).toBe(true);
  } finally {
    companyContent!.publicGuide = true;
  }
});

test('a browser sign-in request cannot claim a fresh local company installation', async () => {
  await resetDeployment();
  const origin = 'http://127.0.0.1:8787';
  const bindings: AppBindings = { ...env, APP_URL: origin, LOCAL_DEVELOPMENT: 'true', MAIL_PROVIDER: 'development' };
  const app = createApi();
  const signIn = (headers: Record<string, string>) => app.fetch(new Request(origin + '/api/auth/magic', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ email: bindings.SETUP_OWNER_EMAIL }),
  }), bindings);
  const workspaceCount = () => bindings.DB.prepare('SELECT COUNT(*) AS n FROM workspaces').first('n');
  expect((await signIn({})).status).toBe(403);
  expect(await workspaceCount()).toBe(0);
  const host = new URL(origin).host;
  expect((await signIn({ Host: host })).status).toBe(200);
  expect(await workspaceCount()).toBe(0);

  const proofKey = await sessionDigest(bindings.SESSION_SECRET!, 'slate:operator-auth:v1');
  const proof = await sessionDigest(proofKey, 'local-cli\0sign-in');
  expect((await signIn({ Host: host, 'x-rer-local-cli': proof })).status).toBe(200);
  expect(await workspaceCount()).toBe(1);
  expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM pages').first('n')).toBe(2);
});
