import { attachmentVersionsJourney } from './attachment-versions-journey.mjs';
import {equationsDiagramsJourney} from './equations-diagrams-journey.mjs';
import {mediaBlocksJourney} from './media-blocks-journey.mjs';
import {routeJourneyApi} from './routed-journey-api.mjs';
import {actorRequestPeaks} from './journey-api.mjs';
import {decisionEditJourney} from './decision-edit-journey.mjs';
import {decisionImmutabilityJourney} from './decision-immutability-journey.mjs';
import {decisionLogJourney} from './decision-log-journey.mjs';
import {automationRunLogJourney} from "./automation-run-log-journey.mjs";
import {contentQueryJourney} from './content-query-journey.mjs';
import {publicProfileJourney} from './public-profile-journey.mjs';
import {transferJobsJourney} from './transfer-jobs-journey.mjs';
import { commentAuthorshipJourney } from './comments-journey.mjs';
import { pageStatusJourney } from './page-status-journey.mjs';
import { publicationJourney } from './publication-journey.mjs';
import {unpublishedChangesJourney} from './unpublished-changes-journey.mjs';
import {pageDetailsJourney} from './page-details-journey.mjs';
import {syncedCustodyJourney,syncedHistoryJourney,syncedMemberErasureJourney} from './synced-custody.mjs';
import {peopleJourney} from './people-journey.mjs';
import {workspaceAuthorityJourney} from './workspace-authority-journey.mjs';
import {syncedJourney} from './synced-journey.mjs';
import {touchDatabaseToolsJourney,standaloneChartJourney} from './touch-database-tools-journey.mjs';
import {archiveRetentionJourney} from './archive-retention-journey.mjs';
import {touchManagementJourney} from './touch-management-journey.mjs';
import {touchPageToolsJourney} from './touch-page-tools-journey.mjs';
import {touchOperatorJourney} from './touch-operator-journey.mjs';
import {columnsJourney} from './columns-journey.mjs';
import {beginTouchJourney} from './touch-journey.mjs';
import {touchCommentJourney,touchPublishShareJourney} from './touch-page.mjs';
import {touchDatabaseJourney} from './touch-database.mjs';
import { samlJourney } from './saml-journey.mjs';
import { folderJourney } from './folder-journey.mjs';
import {tablesJourney} from './tables-journey.mjs';
import {providerEmbedsJourney} from './provider-embeds-journey.mjs';
import { exportCommentsJourney } from './export-comments-journey.mjs';
import { backupsJourney } from './backups-journey.mjs';
import { presentationJourney } from './presentation-journey.mjs';
import { analyticsJourney } from './analytics-journey.mjs';
import { reactionsJourney } from './reactions-journey.mjs';
import { pageDisplayJourney } from './page-display-journey.mjs';
import { createInPlaceJourney } from './create-in-place-journey.mjs';
import { statusProfileJourney } from './status-profile-journey.mjs';
import assert from 'node:assert/strict';
import { journeyTest as test } from './journey-shard.mjs';
import { expect } from '@playwright/test';

// Consecutive steps share their parent journey's workspace and registration.
async function step(name, run) {
  console.log('JOURNEY STEP', JSON.stringify({name, startMs: Math.round(performance.now())}));
  try { await run(); }
  catch (cause) {
    if (cause instanceof Error) { cause.message = `Step ${name} failed: ${cause.message}`; throw cause; }
    throw new Error(`Step ${name} failed: ${String(cause)}`);
  }
}
import { accessible, setupWorkspace, withWorkspace } from './browser-support.mjs';
import { commentJourney, searchJourney, settingsJourney, shareJourney, writeJourney } from './core-journeys.mjs';
import { permissionLevelsJourney } from './sharing-journey.mjs';
import { askDraftJourney } from './ask-journey.mjs';
import { withSecondPerson, call } from './two-people-support.mjs';
import { concurrentEditingJourney } from './two-people-editing.mjs';
import { collaborationPresenceJourney } from './collaboration-presence-journey.mjs';
import { liveCollaborationJourney } from './live-collaboration.mjs';
import { accessChangeJourney } from './two-people-access.mjs';
import { versionDeletionJourney } from './version-deletion-journey.mjs';
import {historyInventoryJourney} from './history-inventory-journey.mjs';
import { historyJourney } from './two-people-history.mjs';
import { databaseJourney } from './database-journey.mjs';
import { databaseEmbedJourney } from './database-embed-journey.mjs';
import { recordDetailJourney } from './record-detail-journey.mjs';
import { reviewRequestJourney } from './review-request-journey.mjs';
import { requiredReadingJourney } from './required-reading-journey.mjs';
import { hubJourney } from './hub-journey.mjs';
import { blogJourney } from './blog-journey.mjs';
import { followingJourney } from './following-journey.mjs';
import { treeFilterJourney } from './tree-filter-journey.mjs';
import { failedSaveJourney } from './failed-save-journey.mjs';
import { sharedNavigationJourney } from './shared-navigation-journey.mjs';
import { globalCreateJourney } from './global-create-journey.mjs';
import { templateCaptureJourney } from './template-capture-journey.mjs';
import { starterTemplatesJourney } from './starter-templates-journey.mjs';
import { templateGalleryJourney } from './template-gallery-journey.mjs';
import { templateSnapshotJourney } from './template-snapshot-journey.mjs';
import { taskAssignmentJourney } from './task-assignment-journey.mjs';
import { recordTemplatesJourney } from './record-templates-journey.mjs';
import { pageLockBrowserJourney } from './page-lock-journey.mjs';
import { keyboardPageCreationJourney } from './keyboard-page-creation-journey.mjs';
import { outlineJourney } from './outline-journey.mjs';
import { groupMentionJourney } from './group-mentions-journey.mjs';
import { taskReportJourney } from './task-report-journey.mjs';
import { myTasksJourney } from './my-tasks-journey.mjs';
import { trustRankingJourney } from './trust-ranking-journey.mjs';
import { chatJourney } from './chat-journey.mjs';
import { todayOutcomesJourney } from './today-outcomes-journey.mjs';

// Retain both responsive branches: desktop sidebar visibility and horizontal
// column geometry are unique assertions, while the phone case checks stacking.
for (const width of [390, 1440]) {
  test(`real core-wiki and touch-member journeys at ${width}px`, { timeout: width === 390 ? 780000 : 720000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      if(width===390)await transferJobsJourney(state);
      const refused = await call(state.context, state.origin, 'GET', '/api/ai/availability');
      assert.equal(refused.status, 403);
      assert.equal(refused.body.code, 'FEATURE_DISABLED');
      await expect(state.page.getByRole('button', { name: 'Ask', exact: true })).toHaveCount(0);
      await state.page.getByRole('button', { name: 'More', exact: true }).click();
      await expect(state.page.getByRole('menu').getByRole('menuitem', { name: 'Ask', exact: true })).toHaveCount(0);
      await state.page.keyboard.press('Escape');
      let pageId,touch;
      try {
        await step('BLOCK-001 — a new page body takes real keystrokes, including before it finishes loading, and keeps them through committed save, offline draft recovery, reconnect and leaving; touch member creates, inserts and drags blocks', async () => { pageId = await writeJourney(state, width); touch=await beginTouchJourney(state,width);await columnsJourney(state,width,touch); });
        assert.ok(pageId, 'Writing must complete before dependent journeys.');
        assert.ok(touch, 'Touch-member writing must complete before its dependent journeys.');
        await step('anchored comment, reset composer, reply and resolve; touch member comments and resolves', async () => {await commentJourney(state, pageId);await commentAuthorshipJourney(state, width);await touchCommentJourney(touch,touch.pageId);});
        await step('invite existing member, persisted grant and canonical copied link; touch member publishes and shares', async () => {
          const restoreTransport = await routeJourneyApi(state.context, state.origin);
          try { await shareJourney(state, pageId); }
          finally { await restoreTransport(); }
          await touchPublishShareJourney(touch,touch.pageId);
        });
        await step('PAGE-007 populated Details and full-member ownership preserve grants under replay and edit-only refusal', async () => {await withSecondPerson(state,width,people=>pageDetailsJourney(state,people));});
        await step('query, highlighted results and opening exact page; touch Search, Inbox, My tasks and review queues', async () => {await searchJourney(state, pageId);await touchOperatorJourney(state,touch);});
        await step('published readers, editor indication, republish and lossless discard', () => withSecondPerson(state, width, people => unpublishedChangesJourney(state, people)));
        await step('STAT-002 — member status changes retain one status, activity and exact search/query membership', () => pageStatusJourney(state));
        // Finish earlier page notifications before connecting the chat journey destinations.
        await state.runScheduled();
        await chatJourney(state, width);
        await step('STAT-005 — status profiles preserve vocabulary and page revisions', () => statusProfileJourney(state, width));
        if (width === 390) {
          await withSecondPerson(state, width, people => step('REV-002 complete page histories and current readers on a phone', () => historyInventoryJourney(state, people)));
          await automationRunLogJourney(state,touch);
          await standaloneChartJourney(state,{proofOnly:true});
          await templateCaptureJourney(state);
          await templateGalleryJourney(state);
          await archiveRetentionJourney(state,touch);
          await withSecondPerson(state, width, people => step('DB-015 — template handover and revoked-saver pause on a phone', () => recordTemplatesJourney(state, people)));
          await withSecondPerson(state, width, people => step('REV-006 — numbered deletion tombstone on a phone', () => versionDeletionJourney(state, people)));
          // One phone smoke visits the main screens; functional journeys use desktop
          // except where an assertion distinguishes the phone layout or touch input.
          for (const route of ['/app', `/app/pages/${pageId}`, '/app/search', '/app/inbox', '/app/tasks', '/app/review', '/app/templates', '/app/settings']) {
            const response = await state.page.goto(state.origin + route, { waitUntil: 'networkidle' });
            assert.equal(response.status(), 200, `Phone smoke: ${route}`);
            await expect(state.page.getByRole('main')).toHaveCount(1);
            await accessible(state.page, `phone smoke ${route}`);
          }
        }
        await step('DEC-004 — populated native decision filters, current access and exact accepted navigation', () => decisionLogJourney(state, width));
        // Keep this member's private media fixtures after the workspace archive proof.
        await step('BLOCK-008 native media upload and link persistence with scoped appearance', () => mediaBlocksJourney(state));
        // Keep the exact log corpus before DEC-003 leaves retained lineage visible.
        await step('DEC-003 — immutable accepted snapshots, stale evidence and two-way lineage', () => withSecondPerson(state, width, people => decisionImmutabilityJourney(state, people)));
        const actors = actorRequestPeaks(state.origin);
        console.log('CORE JOURNEY REQUEST BUDGET', JSON.stringify({width, windowMs: 60000, nativeLimit: 600, marginCeiling: 500, actors}));
        const ownerPeak = actors.find(row => row.actor === 'browser-owner').peak;
        console.log(`OWNER PEAK after: ${ownerPeak}/min at ${width}px`);
        assert.ok(ownerPeak <= 500, `Owner rolling-minute peak ${ownerPeak} exceeds the 500 request margin`);
      } finally {await touch?.close();}
    }, {}, { scheduled: true, slack: true });
  });
}

for (const width of [1440]) {
  test(`provider embeds load only on interaction and [EMBED-004] files respect reader access at ${width}px`, {timeout:240000}, async()=>{
    await withWorkspace({width,height:width===1440?1000:844},'core-wiki',async state=>{await setupWorkspace(state);await providerEmbedsJourney(state);}, {}, {folders:true});
  });
}

for (const width of [390]) {
  test(`space tree title filtering preserves ancestors, access and expansion at ${width}px`, { timeout: 420000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await treeFilterJourney(state);
      await state.switchIdentity('owner');
      await settingsJourney(state,width);
      await workspaceAuthorityJourney(state,width);
    }, {RER_DEMO:'0'});
  });
}

for (const width of [1440]) {
  test(`spreadsheet tables merge, sort and round-trip through edited database records at ${width}px`, {timeout:480000}, async ()=>{
    await withWorkspace({width,height:width===1440?1000:844},'core-wiki',async state=>{
      await setupWorkspace(state);
      await tablesJourney(state);
      // Keep the independently set up database case with database round trips.
      // Its assertions and member authority remain unchanged.
      const touch=await beginTouchJourney(state,width,{writePage:false});
      try {
        await step('remove a field with impact confirmation and export current view CSV; touch member edits all six layouts and uses charts, templates and automations', async () => {await databaseJourney(state);await touchDatabaseJourney(touch,touch.containerId);await touchDatabaseToolsJourney(state,touch);});
      } finally {await touch.close();}
    }, {}, {scheduled:true});
  });
}

for (const width of [1440]) {
  test(`shared page invitations name their space and disappear on revocation at ${width}px`, { timeout: 240000 }, async t => {
    const phase = async (name, run) => {
      const started = performance.now();
      try { return await run(); }
      finally { t.diagnostic(`Sharing phase ${name}: ${Math.round(performance.now() - started)} ms`); }
    };
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await phase('navigation', () => withSecondPerson(state, width, people => sharedNavigationJourney(state, people)));
      await phase('synced custody', () => syncedCustodyJourney(state,width));
      await phase('synced history', () => syncedHistoryJourney(state,width));
      await phase('synced erasure', () => syncedMemberErasureJourney(state,width));
    });
  });
}

// The full matrix took 237.18s on hosted Ubuntu before runner variation pushed
// it past 240s. Split its independent operation families into fresh installations;
// both retain complete inventories, every replay and final revoked-capture check.
// The original sharing journey and every case retain the 240-second deadline.
for (const [level, section] of [['full', 'page'], ['full', 'discussion'], ['edit', 'all'], ['comment', 'all'], ['view', 'all']]) {
  const operations = section === 'all' ? '' : section === 'page' ? ' for page changes' : ' for discussion and sharing';
  test(`native ordinary page ${level} authority retains inventories and refuses revoked captures${operations} at 1440px`, { timeout: 240000 }, async t => {
    await withWorkspace({ width: 1440, height: 1000 }, 'core-wiki', async state => {
      const setup = performance.now();
      await setupWorkspace(state);
      t.diagnostic(`Sharing ${level}/${section} setup: ${Math.round(performance.now() - setup)} ms`);
      const matrix = performance.now();
      try { await permissionLevelsJourney(state, { levels: [level], section }); }
      finally { t.diagnostic(`Sharing ${level}/${section} matrix: ${Math.round(performance.now() - matrix)} ms`); }
    });
  });
}

for (const width of [1440]) {
  test(`SEARCH-011 — verified, unverified and lapsed pages rank in order with badges, near-duplicates collapse and published views carry no trust at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await trustRankingJourney(state);
    });
  });
}

for (const width of [1440]) {
  test(`named review request, reviewer queue, exact verify and overdue escalation at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => reviewRequestJourney(state, people));
      await syncedJourney(state,width);
      await peopleJourney(state,width);
      // Publication reviews here do not race a suite lane starting beside the journeys.
      await withSecondPerson(state, width, people => step('REV-006 — numbered deletion leaves an attributed tombstone', () => versionDeletionJourney(state, people)));
    }, {}, { scheduled: true });
  });
}

for (const width of [1440]) {
  test(`TMPL-007 starter templates are found by category; touch spaces, templates, archive and workspace settings work at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await templateCaptureJourney(state);
      await starterTemplatesJourney(state).catch(async cause => {
        await state.page.screenshot({ path: `.artifacts/ui-convergence/starter-templates-${width}-failure.png`, fullPage: true });
        throw cause;
      });
      const touch=await beginTouchJourney(state,width);try{await touchManagementJourney(state,touch);}finally{await touch.close();}
    });
  });
}

for (const width of [1440, 390]) {
  test(`COLLAB-001 — two editors merge one paragraph, reconnect and keep revoked drafts local at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await withSecondPerson(state, width, people => liveCollaborationJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`two people edit at once, lose access mid-edit and restore history at ${width}px`, { timeout: 420000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, async people => {
        await step('different blocks, same block, title and unreachable server', () => concurrentEditingJourney(state, people));
        await step('removed, narrowed and expired access with unsaved typing', () => accessChangeJourney(state, people, width));
        await step('restore writes a new revision; citations resolve to theirs', () => historyJourney(state, people));
      });
    });
  });
}

for (const width of [1440]) {
  test(`readable exports retain discussions through HTML and Markdown re-import at ${width}px`, { timeout: 360000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => exportCommentsJourney(state, people));
      await backupsJourney(state);
      await folderJourney(state);
      await transferJobsJourney(state);
    }, {}, { backups: true, folders: true, scheduled: true });
  });
}

for (const width of [1440]) {
  test(`global create names destinations for every content kind at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await globalCreateJourney(state).catch(async cause => {
        await state.page.screenshot({ path: `.artifacts/ui-convergence/global-create-${width}-failure.png`, fullPage: true });
        console.error(cause);
        throw cause;
      });
      // Template snapshots keep their own registration's time and request budget;
      // globalCreateJourney ends signed in as the reader, so return to the owner.
      await state.switchIdentity('owner');
      await step('TMPL-003 — native template copies retain their snapshot through template update, archive and delete', () => templateSnapshotJourney(state));
    });
  });
}

for (const width of [1440]) {
  test(`BLOCK-016 — task reports, My tasks and typed assignments preserve reader access and completion at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, async people => {
        const retained = new Set((await state.api('/api/pages')).items.map(item => item.id));
        const retireTaskPages = async () => {
          await Promise.all([people.alice.page.goto('about:blank'), people.bob.page.goto('about:blank')]);
          for (const item of (await state.api('/api/pages')).items.filter(item => !retained.has(item.id))) {
            const document = await state.api(`/api/pages/${item.id}`);
            const response = await call(state.context, state.origin, 'POST', `/api/archive/${item.id}`, {operationKey:crypto.randomUUID(),expectedRevisionId:document.page.revisionId,action:'trash'});
            assert.equal(response.status, 200, `Retire completed task scenario page ${item.id}`);
          }
        };
        await step('BLOCK-016 — task report access, inline completion and published sign-in notice', () => taskReportJourney(state, people));
        await retireTaskPages();
        await step('NAV-007 — assigned open tasks, due dates, completion and revoked access', () => myTasksJourney(state, people));
        await retireTaskPages();
        await step('BLOCK-015 — typed assignment, due date, exactly one notification and overdue state', () => taskAssignmentJourney(state, people));
      });
    });
  });
}

for (const width of [1440]) {
  test(`page creation destinations and editor locks preserve readable content at ${width}px`, { timeout: 300000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await step('TREE-005 — create in place names root and child destinations', () => createInPlaceJourney(state));
      await state.switchIdentity('owner');
      await step('review, publish, edit and cancel a scheduled publication', () => publicationJourney(state));
      await step('WEB-007 — public profiles retain exposure and current publication authority', () => publicProfileJourney(state));
      await state.switchIdentity('owner');
      await withSecondPerson(state, width, people => step('PAGE-015 — locks protect content while editors comment and unlock', () => pageLockBrowserJourney(state, people)));
    }, {}, {scheduled:true});
  });
}

for (const width of [1440]) {
  test(`DB-015 — a database's Templates tab says a schedule runs as its last saver, and a re-save hands it over at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => recordTemplatesJourney(state, people));
    }, {}, { scheduled: true });
  });
}

for (const width of [1440]) {
  test(`SAML sign-in verifies the domain and signatures while preserving guest and designated-owner access at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await samlJourney(state);
    }, {}, { scheduled: true, saml: true });
  });
}

for (const width of [1440]) {
  test(`editable space home and curated company hub for a new member at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => hubJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`page and space readership show people, author views and inclusive dates at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => analyticsJourney(state, people));
    }, {}, {scheduled:true,webhooks:true});
  });
}

for (const width of [1440]) {
  test(`group mentions preview readers and refuse oversized groups at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => groupMentionJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`CONT-012 a watched space's create, edit sessions and comment appear once each in Home's Following at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => followingJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`space blog post reaches a follower's inbox and Home at ${width}px`, { timeout: 240000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => blogJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`rejected writes retain drafts and require explicit retry at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await failedSaveJourney(state);
    });
  });
}

for (const width of [1440]) {
  test(`page and comment reactions identify people without notifications or views at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => reactionsJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`flagship no-provider Ask retains a page-scoped draft at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'flagship', async state => {
      await setupWorkspace(state);
      await askDraftJourney(state);
      await todayOutcomesJourney(state);
    }, {}, {scheduled:true});
  });
}

for (const width of [1440]) {
  test(`presentation paginates read-only slides; touch history, details and exports work at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await presentationJourney(state);
      const touch=await beginTouchJourney(state,width);try{await touchPageToolsJourney(touch);await step('ARCH-004 — populated archive retention and exact cascade confirmation by touch', () => archiveRetentionJourney(state,touch));}finally{await touch.close();}
    });
  });
}

for (const width of [1440]) {
  test(`page display settings are shared and survive export and import at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => pageDisplayJourney(state, people));
    });
  });
}

for (const width of [1440]) {
  test(`page outline follows headings and navigates long pages at ${width}px`, { timeout: 600000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await outlineJourney(state);
      await settingsJourney(state,width);
      await workspaceAuthorityJourney(state,width);
    }, {RER_DEMO:'0'});
  });
}

// Give the complete query journey its own workspace and deadline, keeping the
// established member journey's timeout and every query assertion unchanged.
for (const width of [1440, 390]) {
  test(`BLOCK-010 — native content queries retain criteria and current-reader results at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await contentQueryJourney(state, width);
    });
  });
  test(`DB-011 — live database embeds retain criteria and current-reader rows at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await databaseEmbedJourney(state, width);
    });
  });
}

// DEC-006 already owns an independent workspace. Give each responsive branch
// its own deadline so the core/touch journeys retain their established budgets.
// Prior native runs took 232–327 seconds including setup; 420 allows margin.
for (const width of [390, 1440]) {
  test(`DEC-006 — native proposal edits retain exact revisions and refuse unchanged or unauthorized writes at ${width}px`, { timeout: 420000 }, async t => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async proposal => {
      const setup = performance.now();
      await setupWorkspace(proposal);
      t.diagnostic(`DEC-006 setup at ${width}px: ${Math.round(performance.now() - setup)} ms`);
      const editing = performance.now();
      try { await decisionEditJourney(proposal, width); }
      finally { t.diagnostic(`DEC-006 editing at ${width}px: ${Math.round(performance.now() - editing)} ms`); }
    });
  });
}

// Record detail owns its request window instead of extending core/touch or
// database round trips. Keep both responsive branches and all native assertions.
// Native cloud runs took 280s (phone) and reached the desktop revocation phase
// at 300s; these new registrations get 360s including setup and runner margin.
for (const width of [390, 1440]) {
  test(`DB-012 and DB-002 — populated record detail and actual relation records at ${width}px`, { timeout: 360000 }, async t => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      const setup = performance.now();
      await setupWorkspace(state);
      t.diagnostic(`Record detail setup at ${width}px: ${Math.round(performance.now() - setup)} ms`);
      const detail = performance.now();
      try { await recordDetailJourney(state, width); }
      finally { t.diagnostic(`Record detail at ${width}px: ${Math.round(performance.now() - detail)} ms`); }
    });
  });
}

test('IMP-008 — Guru import and card status are available in Settings and on the card', { timeout: 180000 }, async () => {
  const { guruImportJourney } = await import('./guru-import-journey.mjs');
  await withWorkspace({ width: 1440, height: 1000 }, 'core-wiki', guruImportJourney);
});

for (const width of [390, 1440]) {
  test(`PAGE-017 — keyboard child creation and locked template destinations at ${width}px`, { timeout: 180000 }, async () => {
    await withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', async state => {
      await setupWorkspace(state);
      await withSecondPerson(state, width, people => keyboardPageCreationJourney(state, people));
    });
  });
}

test('DB-013 — published forms map conditional guest and anonymous answers and honor abuse and container controls', { timeout: 240000 }, async () => {
  const { databaseFormsJourney } = await import('./database-forms-journey.mjs');
  await withWorkspace({ width: 1440, height: 1000 }, 'core-wiki', async state => {
    await setupWorkspace(state);
    await databaseFormsJourney(state);
  }, {}, { scheduled: true });
});

for (const width of [1440, 390]) {
  test(`BLOCK-022 attachment versions and earlier page revisions at ${width}px`, { timeout: 120_000 }, () =>
    withWorkspace({ width, height: width === 1440 ? 1000 : 844 }, 'core-wiki', attachmentVersionsJourney));
}

test('COLLAB-002 three core-wiki members see live cursors and follow a viewport', {timeout: 120000}, async () => {
  await withWorkspace({width: 1440, height: 1000}, 'core-wiki', async state => {
    await withSecondPerson(state, 1440, people => collaborationPresenceJourney(state, people));
  });
});

test('BLOCK-013 — equations and Mermaid render offline and survive Markdown and Word export', {timeout: 180000}, async () => {
  await withWorkspace({width: 1440, height: 1000}, 'core-wiki', async state => {
    await equationsDiagramsJourney(state);
  });
});

test('CARD-003 — required reading sends one reminder and restricts acknowledgment reports', { timeout: 180000 }, async () => {
  const width = 1440;
  await withWorkspace({ width, height: 1000 }, 'core-wiki', async state => {
    await requiredReadingJourney(state, width);
  }, {}, { scheduled: true });
});
