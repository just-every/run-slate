import { z } from "zod";
import { validDate } from "../work-items/time";

const id = z.string().min(1).max(160);
export const dashboardTileLimit = 8;
export const chartCalculations = ["count", "sum", "average", "minimum", "maximum"] as const;

const source = { databaseId: id, viewId: id, dateField: id, sourceUnavailable: z.literal(true).optional() };
const tile = z.discriminatedUnion("kind", [
  z.strictObject({ ...source, kind: z.literal("view") }),
  z.strictObject({
    ...source,
    kind: z.literal("chart"),
    group: id,
    numeric: id.optional(),
    calculation: z.enum(chartCalculations),
  }),
]).refine(tile => tile.kind !== "chart" || tile.calculation === "count" || tile.numeric, {
  message: "Choose a numeric field for this calculation.",
});

export const dashboardDefinitionSchema = z.strictObject({
  tiles: z.array(tile).max(dashboardTileLimit),
});

export const dashboardRangeSchema = z.strictObject({
  from: z.string().refine(validDate, "Choose a valid start date.").optional(),
  to: z.string().refine(validDate, "Choose a valid end date.").optional(),
}).refine(range => !range.from || !range.to || range.from <= range.to, {
  message: "The end date must be on or after the start date.",
});

export type DashboardDefinition = z.infer<typeof dashboardDefinitionSchema>;
export type DashboardTile = DashboardDefinition["tiles"][number];
export type DashboardRange = z.infer<typeof dashboardRangeSchema>;
