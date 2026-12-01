import { env } from 'cloudflare:test';
import { expect, test, vi } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { resetDeployment } from '../setup/reset-deployment';
import { seedWorkspace, seedMember, seedContainer, seedContainerGrant, sessionFor } from '../setup/fixtures';

vi.mock('../../../src/ext/public-reader-brand.json', () =>
  import('../../../examples/saltmarsh-outdoor/public-reader-brand.json'));

test('the Saltmarsh reader advertises only an anonymously readable home and keeps unavailable links content-free', async () => {
  await resetDeployment();
  const { workspaceId } = await seedWorkspace();
  const { memberId } = await seedMember(workspaceId, {
    role: 'owner', email: 'owner@saltmarsh.test', displayName: 'Store owner', isSetupOwner: true,
  });
  const makeSpace = async () => {
    const { containerId } = await seedContainer(workspaceId, { ownerMemberId: memberId, visibility: 'private' });
    await seedContainerGrant(containerId, { principalKind: 'member', principalId: memberId, level: 'full' });
    return containerId;
  };
  const guideSpace = await makeSpace();
  const supportSpace = await makeSpace();
  const cookie = await sessionFor(memberId);
  const origin = new URL(String(env.APP_URL));
  const bindings = { ...env, SLATE_PROFILE: undefined, PUBLIC_PAGE_HOST: origin.host };
  const app = createApi();
  const mutate = async (path: string, input: object) => {
    const response = await app.request(new URL(path, origin), {
      method: 'POST',
      headers: { cookie, origin: origin.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ operationKey: crypto.randomUUID(), ...input }),
    }, bindings);
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json<{ value: { pageId: string; revisionId: string } }>()).value;
  };
  const title = 'Returning gear to Saltmarsh';
  const body = 'Put the return reference inside the parcel.';
  const guide = await mutate('/api/pages', {
    title, containerId: guideSpace,
    blocks: [{ id: crypto.randomUUID(), blockType: 'paragraph', treePosition: '1', content: { text: [{ text: body }] } }],
  });
  const support = await mutate('/api/pages', { title: 'Contact support', containerId: supportSpace });
  const publish = (page: typeof guide, slug: string, settings = {}) =>
    mutate(`/api/publishing/${page.pageId}`, { expectedRevisionId: page.revisionId, host: origin.host, slug, ...settings });
  const read = async (path: string, status = 200) => {
    const response = await app.request(new URL(path, origin), {}, bindings);
    expect(response.status).toBe(status);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex,nofollow');
    return response.text();
  };
  const brandLink = (path: string) => `class="public-brand" href="${path}" aria-label="Saltmarsh Outdoor Co. home"`;

  await publish(support, 'support', { theme: 'light' });
  expect(await read('/p/support')).toContain(brandLink('/'));
  await publish(guide, 'returns', { theme: 'dark' });

  const light = await read('/p/support');
  expect(light).toContain(brandLink('/p/returns'));
  expect(light).toContain('data-theme="light"');
  expect(light).toContain('--accent:#245868');
  const dark = await read('/p/returns');
  expect(dark).toContain(brandLink('/p/returns'));
  expect(dark).toContain(`<title>${title} · Saltmarsh Outdoor Co.</title>`);
  expect(dark).toContain('Gear support from our Maine warehouse.');
  expect(dark).toContain(body);
  expect(dark).toContain('data-theme="dark"');
  expect(dark).toContain('[data-theme=dark]{--accent:#9dd1db}');

  // A same-host row from a different workspace cannot become a navigation target.
  const other = await seedWorkspace({ name: 'Another company' });
  await env.DB.prepare('UPDATE pages SET workspace_id=? WHERE id=?').bind(other.workspaceId, guide.pageId).run();
  expect(await read('/p/support')).toContain(brandLink('/'));
  await env.DB.prepare('UPDATE pages SET workspace_id=? WHERE id=?').bind(workspaceId, guide.pageId).run();

  await env.DB.prepare("UPDATE containers SET anonymous_access='forbidden' WHERE id=?").bind(guideSpace).run();
  expect(await read('/p/support')).toContain(brandLink('/'));
  expect(await read('/p/returns', 404)).not.toContain(body);
  await env.DB.prepare("UPDATE containers SET anonymous_access='allowed' WHERE id=?").bind(guideSpace).run();
  await publish(guide, 'returns', { revoke: true });
  expect(await read('/p/support')).toContain(brandLink('/'));
  const unavailable = await read('/p/returns', 404);
  expect(unavailable).toContain(brandLink('/'));
  expect(unavailable).toContain('href="/signin">Staff sign-in</a>');
  expect(unavailable).not.toContain(title);
  expect(unavailable).not.toContain(body);
});
