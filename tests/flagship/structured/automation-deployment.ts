import { env, reset } from "cloudflare:test";

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

/**
 * Capture the untouched D1 installation from this file's migration setup.
 * Every scenario still resets all bindings. Rebuild the final schema and seed
 * rows in fresh D1 without replaying the same upgrade chain six more times.
 */
export async function automationDeploymentReset() {
  const db = env.DB;
  // SQLite recreates implicit indexes and FTS shadow tables itself. Keep the
  // creation order of explicit indexes and of triggers on the same table.
  const schema = (await db.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'
      AND tbl_name NOT IN (SELECT name FROM pragma_table_list WHERE type='shadow')
    ORDER BY rowid
  `).all<{type: string; name: string; sql: string}>()).results;
  const tables = schema.filter(item => item.type === "table");
  const names = [...tables.map(item => item.name), "sqlite_sequence"];
  const data = await db.batch<Record<string, unknown>>(names.map(name =>
    db.prepare(`SELECT * FROM ${quote(name)}`)));

  // Restore the original rows before enabling write triggers. Restore the
  // autoincrement counters last, including those of initially empty tables.
  const statements = tables.map(item => db.prepare(item.sql));
  for (const [index, table] of names.entries()) {
    if (table === "sqlite_sequence") statements.push(db.prepare("DELETE FROM sqlite_sequence"));
    for (const row of data[index].results) {
      const columns = Object.keys(row);
      statements.push(db.prepare(
        `INSERT INTO ${quote(table)} (${columns.map(quote)}) VALUES (${columns.map(() => "?")})`,
      ).bind(...Object.values(row)));
    }
  }
  for (const item of schema) {
    if (item.type !== "table") statements.push(db.prepare(item.sql));
  }
  return async () => {
    await reset();
    await env.DB.batch(statements);
  };
}
