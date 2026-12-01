import { Hono } from 'hono';
import type { AppEnvironment } from '../../app/types';
import { featureContext } from '../../app/feature-context';
import { uploadMedia, serveMedia, mediaHistory, restoreMedia } from './service';
import { mediaVersion } from './versions';
import { ApiProblem } from '../../app/problems';
import { z } from 'zod';
import { validatedJson } from '../pages/input';

import { archiveMediaType } from '../imports/archive';
import { refreshSearchAttachments } from '../search/index';

// Browser file pickers can omit the MIME type or send the platform's alias.
function uploadContentType(file: File) {
    const type = file.type || 'application/octet-stream';
    const inferred = archiveMediaType(file.name);
    switch (inferred) {
        case 'text/csv':
            return type === 'application/octet-stream' || type === 'application/vnd.ms-excel' ? inferred : type;
        case 'text/plain':
        case 'text/markdown':
        case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
            return type === 'application/octet-stream' ? inferred : type;
        default:
            return type;
    }
}

const restoreInput = z.object({ operationKey: z.string(), note: z.string().optional() });

export function createMediaRoutes() {
    return new Hono<AppEnvironment>().post('/', async (c) => {
        const form = await c.req.formData(), file = form.get('file');
        if (!(file instanceof File))
            throw new ApiProblem(400, 'FILE_REQUIRED', 'Choose a file.');
        const ctx = featureContext(c);
        const result = await uploadMedia(ctx, {
            operationKey: String(form.get('operationKey') ?? ''), pageId: String(form.get('pageId') ?? ''),
            name: file.name, contentType: uploadContentType(file), bytes: new Uint8Array(await file.arrayBuffer()),
            attachmentId: String(form.get('attachmentId') ?? '') || undefined, note: String(form.get('note') ?? ''),
        });
        await refreshSearchAttachments(ctx, {attachmentId: result.value.id, version: result.value.version});
        return c.json(result);
    }).get('/:id/versions', async c => c.json(await mediaHistory(featureContext(c), c.req.param('id'))))
        .post('/:id/versions/:version/restore', async c => {
            const ctx = featureContext(c);
            const result = await restoreMedia(ctx, c.req.param('id'),
                mediaVersion(c.req.param('version'))!, await validatedJson(c, restoreInput));
            await refreshSearchAttachments(ctx, {attachmentId: result.value.id, version: result.value.version});
            return c.json(result);
        })
        .get('/:id', async c => serveMedia(featureContext(c), c.req.param('id'), c.req.query('display'), mediaVersion(c.req.query('version')), c.req.query('revision')));
}
