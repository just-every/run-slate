import { knowledgeDigestConsumer } from '../notifications/knowledge-digest-types';

/** Cron can leave a successful heartbeat and a quiet-week cursor before setup.
 * Preserve the emptiness check for failures and all other scheduler records. */
export const emptyBootstrapJobsSelect = `SELECT NOT EXISTS(
  SELECT 1 FROM core_job_failures
  WHERE NOT (id='schedule:last-run' AND kind='schedule' AND attempts=0
    AND state='succeeded' AND error_code='')
) AND NOT EXISTS(
  SELECT 1 FROM core_event_cursors WHERE consumer<>'${knowledgeDigestConsumer}'
) AS empty`;
