import type { FeatureContext } from '../../../app/feature-context';
import { commitOperation } from '../../../app/operations';
import { currentSubject, requireWorkspaceOwner } from '../../sharing/current-access';
import { configurationHistory, configurationStatements } from '../../workspace/configuration-history';

export function siteOrigin(value: string) {
  if (!/^https?:\/\/[^/?#\\]+\/?$/i.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.hostname.includes('*')) return null;
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return null;
  return url.origin;
}

export async function extensionSettings(ctx: FeatureContext) {
  await currentSubject(ctx);
  const saved = await configurationHistory<{ origins: string[] }>(ctx, 'extension-configuration');
  return { origins: saved?.value.origins ?? [], revisionId: saved?.revisionId ?? null };
}

export async function saveExtensionSettings(ctx: FeatureContext, input: {
  operationKey: string;
  expectedRevisionId: string | null;
  origins: string[];
}) {
  const origins = [...new Set(input.origins)].sort();
  return commitOperation(ctx, {
    operationKey: input.operationKey,
    action: 'search.extension.configure',
    request: { ...input, origins },
    authorize: () => requireWorkspaceOwner(ctx),
    prepare: async ({ revisionId }) => ({
      entity: { id: ctx.actor.workspaceId, kind: 'workspace', revisionId },
      value: { origins, revisionId },
      statements: await configurationStatements(ctx, 'extension-configuration', revisionId, input.expectedRevisionId, { origins }),
    }),
  });
}
