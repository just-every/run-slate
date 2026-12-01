import { expect, test } from "vitest";
import type { FieldDto, RecordDto, ViewDto } from "../../../src/core/client/records";
import { findViewRecords, visibleViewFields } from "../../../src/core/features/databases/ui/workspace/view-records";

test("view Find matches names and visible text fields without exposing hidden values", () => {
  const fields: FieldDto[] = [
    { id: "lot", name: "Bottling lot", type: "text", config: {}, position: 0 },
    { id: "note", name: "Internal note", type: "text", config: {}, position: 1 },
    { id: "option", name: "Category", type: "select", config: {}, position: 2 },
  ];
  const view: ViewDto = {
    id: "inventory", name: "Stock movements", layout: "table", filters: [],
    sorts: [], groups: [], calculations: {}, display: { visibleFieldIds: ["lot", "option"] },
    position: 0, revisionId: "view-revision",
  };
  const records: RecordDto[] = [
    { pageId: "a", revisionId: "a-revision", title: "Carlton receipt", values: { lot: "YV26-041" } },
    { pageId: "b", revisionId: "b-revision", title: "Collingwood receipt", values: { note: "YV26-041", option: "YV26-041" } },
    { pageId: "c", revisionId: "c-revision", title: "Earlier receipt", values: {} },
  ];
  const shown = visibleViewFields(fields, view);
  expect(shown.map(field => field.id)).toEqual(["lot", "option"]);
  expect(findViewRecords(records, shown, "yv26")).toEqual([records[0]]);
  expect(findViewRecords(records, shown, "COLLINGWOOD")).toEqual([records[1]]);
  expect(findViewRecords(records, shown, "")).toEqual(records);
  expect(findViewRecords(records, visibleViewFields(fields, undefined), "yv26")).toEqual(records.slice(0, 2));
});
