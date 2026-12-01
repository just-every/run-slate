import { Hono } from 'hono';
import { z } from 'zod';
import { featureContext } from '../../../app/feature-context';
import { ApiProblem } from '../../../app/problems';
import type { AppEnvironment } from '../../../app/types';
import { requireStepUp } from '../../session/step-up';
import { currentSubject, requireWorkspaceOwner } from '../../sharing/current-access';
import { search } from '../service';
import { extensionSettings, saveExtensionSettings, siteOrigin } from './settings';

const settingsInput = z.strictObject({
  operationKey: z.string().min(8).max(160),
  expectedRevisionId: z.string().min(1).max(128).nullable(),
  origins: z.array(z.string().trim().max(300).transform((value, ctx) => {
    const origin = siteOrigin(value);
    if (origin) return origin;
    ctx.addIssue({ code: 'custom', message: 'Use an exact HTTPS origin.' });
    return z.NEVER;
  })).max(50),
});

const queryInput = z.union([
  z.strictObject({ q: z.string().trim().min(1).max(1000) }),
  z.strictObject({ title: z.string().trim().min(1).max(240) }),
]);

function titleQuery(title: string) {
  // Treat site-controlled text as literal search terms. A title can contain
  // separators, product names and issue numbers in addition to the record name.
  const words = title.match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)].slice(0, 8).map(word => `"${word}"`).join(' OR ');
}

export function createExtensionRoutes() {
  const routes = new Hono<AppEnvironment>();
  routes.get('/settings', async c => c.json(await extensionSettings(featureContext(c))));
  routes.put('/settings', async c => {
    await requireWorkspaceOwner(featureContext(c));
    const parsed = settingsInput.safeParse(await c.req.json());
    if (!parsed.success) throw new ApiProblem(400, 'INVALID_EXTENSION_SETTINGS', 'Enter up to 50 exact HTTPS origins, one per line. Localhost and 127.0.0.1 also support HTTP.');
    await requireStepUp(c, 'domains:change');
    return c.json(await saveExtensionSettings(featureContext(c), parsed.data));
  });
  routes.get('/results', async c => {
    const keys = [...new URL(c.req.url).searchParams.keys()];
    if (keys.length !== 1) throw new ApiProblem(400, 'INVALID_QUERY', 'Supply one query or record title.');
    const input = queryInput.safeParse(c.req.query());
    if (!input.success) throw new ApiProblem(400, 'INVALID_QUERY', 'Supply one query or record title.');
    const query = 'q' in input.data ? input.data.q : titleQuery(input.data.title);
    if (!query) return c.json({ items: [] });
    const result = await search(featureContext(c), { query, limit: 12 }, 'browser-extension');
    return c.json({ items: result.items.map(({ title, href, kind, trust }) => ({
      title, href, kind, verified: trust?.state === 'verified',
    })) });
  });
  routes.get('/download', async c => {
    await currentSubject(featureContext(c));
    const { extensionZip } = await import('./package');
    return new Response(extensionZip(new URL(c.get('runtimeConfig').appUrl!)), { headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="slate-browser-extension.zip"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    } });
  });
  return routes;
}
