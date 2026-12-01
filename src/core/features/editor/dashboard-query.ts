import type { FeatureContext } from "../../app/feature-context";
import { ApiProblem } from "../../app/problems";
import { chartView, queryView } from "../databases/views";
import { readPage } from "../pages/service";
import { dashboardDefinitionSchema, dashboardRangeSchema } from "./dashboard-definition";

type SavedView = Awaited<ReturnType<typeof queryView>>;
type DashboardView = Pick<SavedView, "view" | "fields" | "records" | "groups" | "calculations">;

export type DashboardTileResult =
  | { kind: "unavailable" }
  | { kind: "chart"; title: string; chart: ReturnType<typeof chartView> }
  | { kind: "view"; databaseId: string; result: DashboardView };

export async function readDashboard(
  ctx: FeatureContext,
  pageId: string,
  blockId: string,
  input: unknown,
) {
  const document = await readPage(ctx, pageId);
  const block = document.blocks.find(b => b.id === blockId && b.blockType === "dashboard");
  if (!block) throw new ApiProblem(404, "NOT_FOUND", "Not found.");

  const range = dashboardRangeSchema.safeParse(input);
  if (!range.success)
    throw new ApiProblem(400, "INVALID_DASHBOARD_RANGE", range.error.issues[0].message);
  const { definition } = block.content as { definition?: unknown };
  const parsed = dashboardDefinitionSchema.safeParse(definition);
  if (!parsed.success)
    throw new ApiProblem(409, "INVALID_DASHBOARD", "This dashboard’s saved configuration is invalid.");

  // Tiles sharing a source and date field share one query under this reader.
  const queries = new Map<string, Promise<SavedView>>();
  const tiles: DashboardTileResult[] = [];
  for (const tile of parsed.data.tiles) {
    if (tile.sourceUnavailable) {
      tiles.push({ kind: "unavailable" });
      continue;
    }
    const { databaseId, viewId, dateField } = tile;
    const key = JSON.stringify([databaseId, viewId, dateField]);
    let query = queries.get(key);
    if (!query) {
      query = queryView(ctx, databaseId, viewId, undefined, { ...range.data, field: dateField });
      queries.set(key, query);
    }
    try {
      const { database: _database, ...result } = await query;
      if (tile.kind === "chart") {
        const chart = chartView(result, tile.group, tile.numeric, tile.calculation);
        const groupName = result.fields.find(field => field.id === tile.group)?.name;
        const measure = tile.calculation === "count" ? "Record count"
          : `${tile.calculation[0].toUpperCase()}${tile.calculation.slice(1)} of ${result.fields.find(field => field.id === tile.numeric)?.name}`;
        tiles.push({ kind: "chart", title: `${measure} by ${groupName}`, chart });
      } else {
        tiles.push({ kind: "view", databaseId, result });
      }
    } catch (error) {
      if (!(error instanceof ApiProblem) ||
          (error.status !== 404 && !["DASHBOARD_DATE_FIELD", "INVALID_CHART"].includes(error.code)))
        throw error;
      tiles.push({ kind: "unavailable" });
    }
  }
  const access = await ctx.db.prepare("SELECT epoch FROM core_acl_epoch WHERE id=1").first<{ epoch: number }>();
  if (access?.epoch !== ctx.authorizationEpoch)
    throw new ApiProblem(409, "DASHBOARD_ACCESS_CHANGED", "Access changed while loading the dashboard. Try again.");
  return { tiles };
}
