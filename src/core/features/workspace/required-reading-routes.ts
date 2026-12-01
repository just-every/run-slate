import { Hono } from 'hono';
import { z } from 'zod';
import { featureContext } from '../../app/feature-context';
import type { AppEnvironment } from '../../app/types';
import { requiredId } from '../navigation/request';
import { parseBody } from './routes';
import {
  acknowledgeRequiredReading, assignRequiredReading, listRequiredReading, requiredReadingReport, resumeRequiredReadingReminders,
} from './required-reading';

const operationKey = z.string().min(8).max(160);
const id = z.string().min(1).max(128);
const assignment = z.object({ operationKey, pageId: id, groupId: id, days: z.number().int().min(1).max(365) }).strict();
const command = z.object({ operationKey }).strict();

export function createRequiredReadingRoutes() {
  return new Hono<AppEnvironment>()
    .get('/', async c => c.json(await listRequiredReading(featureContext(c))))
    .post('/', async c => c.json(await assignRequiredReading(featureContext(c), await parseBody(c.req, assignment))))
    .get('/:id', async c => {
      const id = c.req.param('id');
      requiredId(id);
      return c.json(await requiredReadingReport(featureContext(c), id));
    })
    .post('/:id/acknowledge', async c => {
      const id = c.req.param('id');
      requiredId(id);
      const input = await parseBody(c.req, command);
      return c.json(await acknowledgeRequiredReading(featureContext(c), id, input.operationKey));
    })
    .post('/:id/resume-reminders', async c => {
      const id = c.req.param('id');
      requiredId(id);
      const input = await parseBody(c.req, command);
      return c.json(await resumeRequiredReadingReminders(featureContext(c), id, input.operationKey));
    });
}
