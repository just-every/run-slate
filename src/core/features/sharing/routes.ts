import { requestPageAccess } from './request-access';
import { setPageInheritance } from './inheritance';
import { sharingConfiguration, setSharingConfiguration } from './configuration';
import { setContainerAccess } from './container-settings';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnvironment } from '../../app/types';
import { featureContext } from '../../app/feature-context';
import { parseBody } from '../workspace/routes';
import { listGrants,saveGrant } from './grants';
import { pageShareInput, sendPageShare } from './page-shares';
export function createSharingRoutes(){return new Hono<AppEnvironment>()
  .post('/pages/:id/send', async c => c.json(await sendPageShare(featureContext(c), c.req.param('id'), await parseBody(c.req, pageShareInput))))
  .post('/pages/:id/request-access',async c=>c.json(await requestPageAccess(featureContext(c),c.req.param('id'),await parseBody(c.req,z.object({operationKey:z.string().min(8).max(160)}).strict())),202)).put('/pages/:id/inheritance',async c=>c.json(await setPageInheritance(featureContext(c),c.req.param('id'),await parseBody(c.req,z.object({operationKey:z.string().min(8).max(160),expectedRevisionId:z.string().min(1),restricted:z.boolean()}).strict())))).get('/configuration',async c=>c.json(await sharingConfiguration(featureContext(c)))).put('/configuration',async c=>c.json(await setSharingConfiguration(featureContext(c),await parseBody(c.req,z.object({operationKey:z.string().min(8).max(160),expectedRevisionId:z.string().nullable(),levels:z.array(z.enum(['full','edit','comment','view'])).min(1).max(4)}).strict())))).post('/container-settings',async c=>c.json(await setContainerAccess(featureContext(c),await parseBody(c.req,z.object({operationKey:z.string().min(8).max(160),id:z.string().min(1),expectedRevisionId:z.string().min(1),guestAccess:z.enum(['allowed','forbidden']),publicLinkAccess:z.enum(['allowed','forbidden']),anonymousAccess:z.enum(['allowed','forbidden']),visibility:z.enum(['default','open','closed','private'])}).strict())))).get('/pages/:id',async c=>c.json(await listGrants(featureContext(c),'page',c.req.param('id')))).get('/containers/:id',async c=>c.json(await listGrants(featureContext(c),'container',c.req.param('id')))).post('/',async c=>c.json(await saveGrant(featureContext(c),await parseBody(c.req,z.object({operationKey:z.string().min(8).max(160),targetKind:z.enum(['page','container']),targetId:z.string().min(1).max(128),id:z.string().optional(),principalKind:z.enum(['member','group','container','workspace']),principalId:z.string().min(1).max(128),level:z.enum(['view','comment','edit','full']),expiresAt:z.string().datetime().nullable().optional(),revoke:z.boolean().optional(),shareOperationKey:z.string().min(8).max(160).optional()}).strict()))));}
