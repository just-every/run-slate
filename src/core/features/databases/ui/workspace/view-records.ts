import type { FieldDto, RecordDto, ViewDto } from "../../../../client/records";

export function visibleViewFields(fields: FieldDto[], view: ViewDto | undefined) {
  const visible = view?.display.visibleFieldIds;
  return fields.filter(field => !Array.isArray(visible) || visible.includes(field.id));
}

/** Match the record name and visible plain-text fields from the authorized view. */
export function findViewRecords(records: RecordDto[], fields: FieldDto[], search: string) {
  if (!search) return records;
  const needle = search.toLocaleLowerCase();
  const textFields = fields.filter(field => field.type === "text");
  return records.filter(record =>
    record.title.toLocaleLowerCase().includes(needle) ||
    textFields.some(({ id }) => {
      const value = record.values[id];
      return typeof value === "string" && value.toLocaleLowerCase().includes(needle);
    }),
  );
}
