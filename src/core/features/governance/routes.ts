import { Hono } from 'hono';
import { z } from 'zod';
import { featureContext } from '../../app/feature-context';
import type { AppEnvironment } from '../../app/types';
import { parseBody } from '../workspace/routes';
import { requireStepUp } from '../session/step-up';
import { requireWorkspaceOwner } from '../sharing/current-access';
import { updateSpaceGovernance, updateWorkspaceGovernance } from './settings';

const edit = z.object({ operationKey: z.string(), expectedRevisionId: z.string() });
const roles = z.enum(['members', 'owners']);
const workspaceSettings = edit.extend({
  containerCreation: roles, publicPublishing: roles, readableExport: roles, aiUse: roles, guestInvitations: roles,
}).strict();
const spaceSettings = edit.extend({
  classification: z.enum(['standard', 'confidential']), publicLinksException: z.boolean(), aiException: z.boolean(),
}).strict();

export function createGovernanceRoutes() {
  return new Hono<AppEnvironment>()
    .put('/workspace', async c => {
      const input = await parseBody(c.req, workspaceSettings);
      await requireWorkspaceOwner(featureContext(c));
      await requireStepUp(c, 'credentials:mint');
      return c.json(await updateWorkspaceGovernance(featureContext(c), input));
    })
    .put('/spaces/:id', async c => {
      const input = await parseBody(c.req, spaceSettings);
      await requireWorkspaceOwner(featureContext(c));
      await requireStepUp(c, 'credentials:mint');
      return c.json(await updateSpaceGovernance(featureContext(c), c.req.param('id'), input));
    });
}
