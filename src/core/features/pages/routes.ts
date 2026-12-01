import {embedDeployment} from '../editor/embeds/refusal';
import {embedStatus} from '../editor/embeds/service';
import {editSyncedCopy} from '../editor/synced/write';
import {syncedSource} from '../editor/synced/read';
import {fileCard} from '../editor/file-cards/service';
import {embedDocument} from '../editor/embeds/document';
import { mentionGroups, previewMentions } from '../comments/group-mentions';
import { setPageLock } from './locks';
import { pageDetails } from './details';
import { pageLinkCard } from './link-card';
import { openPage } from './open';
import { pageOpenStatements } from '../analytics/service';
import { validatedJson, createPageSchema, updatePageSchema, updateBlockSchema, collaborationBlockSchema, replaceBlocksSchema } from './input';
import { invalidateContentRooms } from '../collaboration/invalidation';
import { bulkPages } from './bulk';
import { ApiProblem } from '../../app/problems';
import { contentQuery, treeExpansion } from './queries';
import { taskReport } from '../work-items/report-query';
import { previewLink, publicPreviewTransport } from '../editor/link-preview';
import { Hono } from 'hono';
import type { AppEnvironment } from '../../app/types';
import { featureContext } from '../../app/feature-context';
import { createPage, readPage, updatePage } from './service';
import { listTreePages, previewMove, movePage, duplicatePage } from './tree';
import { updateBlock, replaceBlocks, restoreParagraph } from '../editor/service';
import { previewPublication } from '../lifecycle/publication-preview';
import { publishPage, cancelSchedule, discardChanges } from '../lifecycle/service';
import { requirePageLevel } from '../sharing/current-access';
import { commitOperation } from '../../app/operations';

async function notifyContentRoom(env: AppEnvironment['Bindings'], pageId: string) {
    try {
        await invalidateContentRooms(env, [pageId]);
    } catch (error) {
        console.error('Live refresh failed after a committed page write.', error);
    }
}

export function createPagesRoutes() {
    const r = new Hono<AppEnvironment>();
    r.post('/bulk', async (c) => c.json(await bulkPages(featureContext(c), await c.req.json())));
    r.post('/link-preview', async (c) => {
        featureContext(c);
        if (c.get('runtimeConfig')?.linkPreviewsEnabled === false)
            throw new ApiProblem(503, 'PREVIEWS_DISABLED', 'The workspace has disabled URL previews.');
        const b = await c.req.json();
        return c.json(await previewLink(b.url, publicPreviewTransport));
    });
    r.get('/', async (c) => c.json(await listTreePages(featureContext(c), c.req.query('containerId'),c.req.query('label'))));
    r.post('/', async (c) => c.json(await createPage(featureContext(c), await validatedJson(c, createPageSchema))));
    r.post('/:id/query', async (c) => c.json(await contentQuery(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/task-report', async (c) => c.json(await taskReport(featureContext(c), c.req.param('id'), await c.req.json())));
    r.get('/:id/expansion', async (c) => c.json(await treeExpansion(featureContext(c), c.req.param('id'))));
    r.post('/:id/expansion', async (c) => c.json(await treeExpansion(featureContext(c), c.req.param('id'), await c.req.json())));
    r.get('/:id/details',async c=>c.json(await pageDetails(featureContext(c),c.req.param('id'),c.get('runtimeConfig')?.appUrl)));
    r.get('/:id/link-card',async c=>c.json(await pageLinkCard(featureContext(c),c.req.param('id'),c.req.query('revision'))));
    r.get('/:id/mention-groups', async c => c.json(await mentionGroups(featureContext(c), c.req.param('id'))));
    r.post('/:id/mention-preview', async c => c.json(await previewMentions(featureContext(c), c.req.param('id'), await c.req.json())));
    r.get('/:id/file-cards/:blockId',async c=>{c.header('Cache-Control','private, no-store');return c.json(await fileCard(featureContext(c),c.req.param('id'),c.req.param('blockId')));});
    r.get('/:id/embeds/:blockId/status',async c=>{c.header('Cache-Control','private, no-store');return c.json(await embedStatus(featureContext(c),c.req.param('id'),c.req.param('blockId'),embedDeployment(c.get('runtimeConfig')?.appUrl??new URL(c.req.url).origin,c.get('runtimeConfig')?.publicPageHost)));});
    r.get('/:id/embeds/:blockId', async c => {
      const document=await readPage(featureContext(c),c.req.param('id'));
      const block=document.blocks.find(b=>b.id===c.req.param('blockId') && b.blockType==='link-card');
      if(!block)throw new ApiProblem(404,'NOT_FOUND','Not found.');
      return embedDocument(block.content);
    });
    r.get('/:id/synced/:blockId',async c=>c.json((await syncedSource(featureContext(c),c.req.param('id'),c.req.param('blockId'))).resolution));
    r.patch('/:id/synced/:blockId',async c=>c.json(await editSyncedCopy(featureContext(c),c.req.param('id'),c.req.param('blockId'),await c.req.json())));
    r.get('/:id', async (c) => c.json(await readPage(featureContext(c), c.req.param('id'))));
    r.patch('/:id', async (c) => { const ctx=featureContext(c),id=c.req.param('id'); const result=await updatePage(ctx,id,await validatedJson(c,updatePageSchema)); return c.json({...result,document:await readPage(ctx,id)}); });
    r.patch('/:id/blocks/:blockId', async (c) => {
        const id = c.req.param('id');
        const input = await validatedJson(c, collaborationBlockSchema);
        const ctx = featureContext(c);
        if (input.mergeText) ctx.credentialGuard = c.get('nativeSessionGuard');
        const result = await updateBlock(ctx, id, c.req.param('blockId'), input);
        if (input.mergeText && !result.receipt.unchanged) await notifyContentRoom(c.env, id);
        return c.json(result);
    });
    r.post('/:id/blocks/:blockId/restore', async (c) => {
        const id = c.req.param('id');
        const ctx = featureContext(c);
        ctx.credentialGuard = c.get('nativeSessionGuard');
        const result = await restoreParagraph(ctx, id, c.req.param('blockId'), await validatedJson(c, updateBlockSchema));
        await notifyContentRoom(c.env, id);
        return c.json(result);
    });
    r.put('/:id/blocks', async (c) => c.json(await replaceBlocks(featureContext(c), c.req.param('id'), await validatedJson(c, replaceBlocksSchema))));
    r.post('/:id/lock', async c => c.json(await setPageLock(featureContext(c), c.req.param('id'), await c.req.json(), true)));
    r.post('/:id/unlock', async c => c.json(await setPageLock(featureContext(c), c.req.param('id'), await c.req.json(), false)));
    r.post('/:id/publish-preview', async (c) => c.json(await previewPublication(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/publish', async (c) => c.json(await publishPage(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/cancel-schedule', async (c) => c.json(await cancelSchedule(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/discard-changes', async (c) => c.json(await discardChanges(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/move-preview', async (c) => c.json(await previewMove(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/move', async (c) => c.json(await movePage(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/duplicate', async (c) => c.json(await duplicatePage(featureContext(c), c.req.param('id'), await c.req.json())));
    r.post('/:id/open', async c => c.json(await openPage(featureContext(c),c.req.param('id'),await c.req.json())));
    return r;
}
