import { z } from "zod";
import { ApiProblem } from "../../app/problems";
import { fieldTypes } from "./values";
const id = z.string().min(1).max(160),
  key = z.string().min(8).max(160),
  values = z.record(z.string(), z.unknown());
const filterOperators = ["eq", "ne", "contains", "gt", "gte", "lt", "lte", "empty", "not-empty"] as const;
const viewSorts = z.array(z.object({ field: id, direction: z.enum(["asc", "desc"]) })).max(100);

const filterRule = z.object({
  field: id,
  op: z.enum(filterOperators),
  value: z.json().optional(),
}).strict();

function embedFilter(depth = 0): z.ZodType<import("./values").Filter> {
  if (depth === 32) return filterRule;
  const children = z.array(z.lazy(() => embedFilter(depth + 1))).max(100);
  return z.union([filterRule, z.object({ and: children }).strict(), z.object({ or: children }).strict()]);
}

const embedCriteria = z.object({ filters: z.array(embedFilter()).max(100).optional(), sorts: viewSorts.optional() });
export const embeddedViewInput = embedCriteria.extend({ pageId: id }).strict();
export const databaseViewBlockContent = z.object({
  definition: embedCriteria.extend({ databaseId: id, viewId: id }).strict().nullable(),
  sourceUnavailable: z.literal(true).optional(),
}).strict();
export const databaseInput = z.object({
  operationKey: key,
  containerId: id,
  title: z.string().max(1000),
  parentPageId: id.optional(),
});
export const lockInput = z.object({
  operationKey: key,
  expectedRevisionId: id,
  locked: z.boolean(),
});
export const fieldInput = z.object({
  operationKey: key,
  expectedRevisionId: id,
  delete: z.boolean().optional(),
  field: z.object({
    id,
    name: z.string().min(1).max(200),
    type: z.enum(fieldTypes),
    config: z.record(z.string(), z.unknown()),
    position: z.number().int().min(0),
  }),
});
export const recordCreateInput = z.object({
  operationKey: key,
  title: z.string().max(1000),
  values,
});
export const recordTemplateInput = z.object({
  operationKey: key,
  id: id.optional(),
  expectedRevisionId: id.optional(),
  name: z.string().min(1).max(200),
  title: z.string().max(1000),
  values,
  blocks: z.array(z.object({ id, blockType: z.string().min(1).max(80), content: z.unknown(), parentBlockId: id.nullable().optional(), treePosition: z.string().min(1).max(160) })).max(500),
  recurrence: z.object({
    frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
    time: z.string(),
    weekdays: z.array(z.number().int()).max(7).optional(),
    dayOfMonth: z.number().int().optional(),
    month: z.number().int().optional(),
  }).nullable(),
});
export const templateDeleteInput = z.object({ operationKey: key, expectedRevisionId: id });
export const templateUseInput = z.object({ operationKey: key });
export const recordUpdateInput = z.object({
  operationKey: key,
  expectedRevisionId: id,
  values,
});
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success)
    throw new ApiProblem(400, "INVALID_INPUT", "Invalid request.", {
      issues: r.error.issues.map((i) => i.message),
    });
  return r.data;
}
export function validateFilter(
  filter: import("./values").Filter,
  fields: import("./values").Field[],
  depth = 0,
): void {
  if (depth > 32 || !filter || typeof filter !== "object")
    throw new ApiProblem(
      400,
      "INVALID_FILTER",
      "Filter must be a bounded expression.",
    );
  if (filter.and || filter.or) {
    const children = filter.and ?? filter.or;
    if (!Array.isArray(children) || children.length > 100)
      throw new ApiProblem(
        400,
        "INVALID_FILTER",
        "Filter rules must be a bounded array.",
      );
    for (const child of children) validateFilter(child, fields, depth + 1);
    return;
  }
  if (
    !fields.some((f) => f.id === filter.field) ||
    !filterOperators.some(operator => operator === filter.op)
  )
    throw new ApiProblem(
      400,
      "INVALID_FILTER",
      "Filter references an unknown field or operator.",
    );
}
export const viewInput = z.object({
  operationKey: key,
  expectedRevisionId: id,
  delete: z.boolean().optional(),
  view: z.object({
    id,
    name: z.string().min(1).max(200),
    layout: z.enum([
      "table",
      "board",
      "list",
      "gallery",
      "calendar",
      "timeline",
    ]),
    filters: z
      .array(
        z.custom<import("./values").Filter>(
          (v) => !!v && typeof v === "object",
        ),
      )
      .max(100),
    sorts: viewSorts,
    groups: z
      .array(z.object({ field: id, hideEmpty: z.boolean().optional() }))
      .max(10),
    calculations: z.record(z.string(), z.string()),
    display: z.record(z.string(), z.unknown()),
    position: z.number().int().min(0),
  }),
});
