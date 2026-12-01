import { Hono } from 'hono';
import type { AppEnvironment } from '../../app/types';
import { featureContext } from '../../app/feature-context';
import { uploadMedia, serveMedia } from './service';
import { ApiProblem } from '../../app/problems';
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

export function createMediaRoutes() {
    return new Hono<AppEnvironment>().post('/', async (c) => {
        const form = await c.req.formData(), file = form.get('file');
        if (!(file instanceof File))
            throw new ApiProblem(400, 'FILE_REQUIRED', 'Choose a file.');
        const ctx = featureContext(c);
        const result = await uploadMedia(ctx, { operationKey: String(form.get('operationKey') ?? ''), pageId: String(form.get('pageId') ?? ''), name: file.name, contentType: uploadContentType(file), bytes: new Uint8Array(await file.arrayBuffer()) });
        await refreshSearchAttachments(ctx, result.value.id);
        return c.json(result);
    }).get('/:id', async (c) => serveMedia(featureContext(c), c.req.param('id'), c.req.query('display')));
}
