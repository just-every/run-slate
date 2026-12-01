import type { ArchivePolicy, Row } from '@runeditrun/rer/modules/portability';
import { ApiProblem } from '../../app/problems';
import { excludedTables, derivedSearchTables } from './tables';
import { forbiddenColumns, schema, type DataRow } from './archive';
import { restoredRecordSchedule, restoredRecordScheduleReason, restoredRow } from './rows';
// Facts and native identity lineage move; execution authority must be renewed.
const restoredAt = '1970-01-01T00:00:00.000Z';
const agentMetadata = 'intelligence_agent_credentials';
const omittedTables = excludedTables.filter(name => name !== agentMetadata);
export async function installationPolicy(db: D1Database) {
  const columns = await schema(db); // Native inventory refuses unregistered product tables and excludes D1 internals.
  // The archive names the workspace's current owner, chosen as sign-in chooses it. A setup
  // owner who removed themselves keeps their flag and must not come back with the archive.
  const owner = columns.members ? (await db.prepare("SELECT email FROM members WHERE role='owner' AND status='active' AND member_kind='member' ORDER BY is_setup_owner DESC,created_at,id LIMIT 1").first<{email:string}>())?.email ?? '' : '';
  columns[agentMetadata] = (await db.prepare(`PRAGMA table_info("${agentMetadata}")`).all<{name:string}>()).results.map(column => column.name);
  const secretColumns: Record<string, string[]> = {};
  for (const [name, names] of Object.entries(columns)) {
    // This native table's NOT NULL UNIQUE digest cannot be omitted. Its export
    // projection replaces it with a non-digest tombstone, as native erasure does.
    const secrets = names.filter(column => forbiddenColumns.test(column) && !(name === agentMetadata && column === 'token_hash'));
    if (secrets.length) secretColumns[name] = secrets;
  }
  return {
    product: 'just-every/slate', excludeTables: omittedTables, derivedTables: [...derivedSearchTables],
    secretColumns, replaceableTables: ['import_native_epoch'],
    requiredConfiguration: ['APP_URL', 'SETUP_OWNER_EMAIL', 'SESSION_SECRET', 'LOCAL_DEVELOPMENT', 'MAIL_PROVIDER', 'MAIL_FROM'],
    buckets: { FILES: {} },
    importSafety: {
      database_record_templates: { paused_at: [restoredAt], paused_reason: [restoredRecordScheduleReason] },
    },
    importRow(_table: string, row: Row) {
      return { ...row, ...restoredRecordSchedule(row, restoredAt) };
    },
    exportRow(table: string, input: Row) {
      if (Object.values(input).some(value => value !== null && typeof value !== "string" && typeof value !== "number")) throw new ApiProblem(409, "INVALID_ARCHIVE_ROW", "The native archive requires scalar product records.");
      const row = input as DataRow;
      if (table === agentMetadata) return { ...row, token_hash: 'erased:' + row.id, scope_json: '{}', expires_at: restoredAt, revoked_at: row.revoked_at ?? restoredAt };
      return restoredRow(table, row, table === 'members' ? owner : '', restoredAt, new Map());
    },
  } satisfies ArchivePolicy;
}
