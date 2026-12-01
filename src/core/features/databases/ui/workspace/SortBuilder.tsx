import type { FieldDto, ViewDto } from "../../../../client/records";

export function SortBuilder({ fields, sorts, onChange }: {
  fields: FieldDto[];
  sorts: ViewDto["sorts"];
  onChange: (next: ViewDto["sorts"]) => void;
}) {
  return <>
      {sorts.map((sort, index) => {
        const update = (next: ViewDto["sorts"][number]) =>
          onChange(sorts.map((entry, position) => position === index ? next : entry));
        return <fieldset key={index}>
          <legend>Sort {index + 1}</legend>
          <label>
            Sort by
            <select aria-label="Sort by" value={sort.field} onChange={event => update({ ...sort, field: event.target.value })}>
              {sort.field !== "$title" && !fields.some(field => field.id === sort.field)
                ? <option value={sort.field}>Unavailable field</option> : null}
              <option value="$title">Name</option>
              {fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
            </select>
          </label>
          <label>
            Direction
            <select aria-label="Direction" value={sort.direction}
              onChange={event => update({ ...sort, direction: event.target.value === "desc" ? "desc" : "asc" })}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
          <button type="button" onClick={() => onChange(sorts.filter((_, position) => position !== index))}>Remove sort</button>
        </fieldset>;
      })}
      <button type="button" disabled={sorts.length >= 100}
        onClick={() => onChange([...sorts, { field: "$title", direction: "asc" }])}>Add sort</button>
  </>;
}
