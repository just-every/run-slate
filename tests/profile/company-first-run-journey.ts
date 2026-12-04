import { env } from 'cloudflare:test';
import { expect, vi } from 'vitest';
import { createApi } from '../../src/core/app/hono';
import type { AppBindings } from '../../src/core/app/types';
import { sessionDigest } from '../../src/core/platform/auth/token';
import { resetDeployment } from '../e2e/setup/reset-deployment';

vi.mock('../../src/first-run.json', () => ({ default: {
  content: { name: 'Harborlight Bicycle Repair', about: 'We repair commuter bicycles.', people: [{ name: 'Mara Finch', role: 'Workshop lead' }] },
} }));

export async function hostedCompanyFirstRun() {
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
    const wiki = await bindings.DB.prepare('SELECT p.title, r.body_json FROM pages p JOIN page_revisions r ON r.id=p.working_revision_id').first<{ title: string; body_json: string }>();
    expect(wiki?.title).toBe('Welcome');
    expect(wiki?.body_json).toContain('We repair commuter bicycles.');
    expect(wiki?.body_json).toContain('Mara Finch');
    expect(await bindings.DB.prepare('SELECT COUNT(*) AS n FROM public_exposures').first('n')).toBe(0);
  } finally {
    mail.mockRestore();
  }
}

export async function localCompanyFirstRun() {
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
  await bindings.DB.prepare("UPDATE pages SET title='Owner edit'").run();
  expect((await signIn({ Host: host, 'x-rer-local-cli': proof })).status).toBe(200);
  expect(await bindings.DB.prepare('SELECT title FROM pages').all()).toMatchObject({ results: [{ title: 'Owner edit' }] });
}
