import { Hono } from 'hono';
import type { AppEnvironment } from '../../app/types';
import { featureContext } from '../../app/feature-context';
import { uploadMedia, serveMedia, mediaHistory, restoreMedia } from './service';
import { mediaVersion } from './versions';
import { ApiProblem } from '../../app/problems';
import { z } from 'zod';
import { validatedJson } from '../pages/input';

const restoreInput = z.object({ operationKey: z.string(), note: z.string().optional() });

export function createMediaRoutes() {
    return new Hono<AppEnvironment>().post('/', async (c) => {
        const form = await c.req.formData(), file = form.get('file');
        if (!(file instanceof File))
            throw new ApiProblem(400, 'FILE_REQUIRED', 'Choose a file.');
        return c.json(await uploadMedia(featureContext(c), {
            operationKey: String(form.get('operationKey') ?? ''), pageId: String(form.get('pageId') ?? ''),
            name: file.name, contentType: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()),
            attachmentId: String(form.get('attachmentId') ?? '') || undefined, note: String(form.get('note') ?? ''),
        }));
    }).get('/:id/versions', async c => c.json(await mediaHistory(featureContext(c), c.req.param('id'))))
        .post('/:id/versions/:version/restore', async c => c.json(await restoreMedia(featureContext(c), c.req.param('id'),
            mediaVersion(c.req.param('version'))!, await validatedJson(c, restoreInput))))
        .get('/:id', async c => serveMedia(featureContext(c), c.req.param('id'), c.req.query('display'), mediaVersion(c.req.query('version')), c.req.query('revision')));
}
