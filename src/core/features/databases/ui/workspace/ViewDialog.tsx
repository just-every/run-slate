import { FilterBuilder, type FilterValue } from "./FilterBuilder";
import { useRef, useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import type { ViewDto, FieldDto } from "../../../../client/records";

type SortRule = ViewDto["sorts"][number];
const MAX_SORTS = 100;

export function ViewDialog({
  view,
  fields,
  onSave,
  onClose,
}: {
  view: ViewDto;
  fields: FieldDto[];
  onSave: (view: ViewDto) => Promise<void>;
  onClose: () => void;
}) {
  const [layout, setLayout] = useState(view.layout);
  const [filters, setFilters] = useState(view.filters as FilterValue[]);
  const [sorts, setSorts] = useState(() =>
    view.sorts.map((rule, key) => ({ key, rule })),
  );
  const nextSortKey = useRef(view.sorts.length);
  const sortFields = [{ id: "$title", name: "Name" }, ...fields];
  const usedSortFields = new Set(sorts.map(({ rule }) => rule.field));
  const availableSortField = sortFields.find((field) => !usedSortFields.has(field.id));

  function updateSort(key: number, rule: SortRule) {
    setSorts(sorts.map((sort) => (sort.key === key ? { key, rule } : sort)));
  }

  function moveSort(index: number, step: -1 | 1) {
    const reordered = [...sorts];
    const target = index + step;
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    setSorts(reordered);
  }

  return (
    <ActionDialog
      title="View settings"
      action="Save view"
      onClose={onClose}
      onSubmit={async (form) => {
        const group = String(form.get("groupField") ?? "");
        await onSave({
          ...view,
          name: String(form.get("name")),
          layout,
          filters,
          sorts: sorts.map(({ rule }) => rule),
          groups: group
            ? [{ field: group, hideEmpty: form.get("hideEmpty") === "on" }]
            : [],
          display: {
            ...view.display,
            dateField: String(form.get("dateField") ?? ""),
            visibleFieldIds: form.getAll("visible").map(String),
          },
        });
      }}
    >
      <label>
        Name
        <input name="name" required defaultValue={view.name} />
      </label>
      <label>
        Layout
        <select
          value={layout}
          onChange={(e) => setLayout(e.target.value as ViewDto["layout"])}
        >
          {["table", "board", "list", "gallery", "calendar", "timeline"].map(
            (value) => (
              <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>
            ),
          )}
        </select>
      </label>
      {["calendar", "timeline"].includes(layout) ? (
        <label>
          Date field
          <select
            name="dateField"
            required
            defaultValue={String(view.display.dateField ?? "")}
          >
            <option value="">Choose date field</option>
            {fields
              .filter((field) => field.type === "date")
              .map((field) => (
                <option key={field.id} value={field.id}>
                  {field.name}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      <label>
        Group by
        <select name="groupField" defaultValue={view.groups[0]?.field ?? ""}>
          <option value="">No grouping</option>
          {fields
            .filter(
              (field) => !["file", "formula", "rollup"].includes(field.type),
            )
            .map((field) => (
              <option key={field.id} value={field.id}>
                {field.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          name="hideEmpty"
          defaultChecked={view.groups[0]?.hideEmpty}
        />
        Hide empty groups
      </label>
      <fieldset className="view-sorts">
        <legend>Sorts</legend>
        {sorts.map(({ key, rule }, index) => (
          <fieldset className="view-sort" key={key}>
            <legend>Sort {index + 1}</legend>
            <label>
              Field
              <select
                value={rule.field}
                onChange={(event) => updateSort(key, { ...rule, field: event.target.value })}
              >
                {!sortFields.some((field) => field.id === rule.field) && (
                  <option value={rule.field} disabled>Unavailable field</option>
                )}
                {sortFields.map((field) => (
                  <option
                    key={field.id}
                    value={field.id}
                    disabled={field.id !== rule.field && usedSortFields.has(field.id)}
                  >
                    {field.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Direction
              <select
                value={rule.direction}
                onChange={(event) => updateSort(key, {
                  ...rule,
                  direction: event.target.value as SortRule["direction"],
                })}
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </select>
            </label>
            <div className="view-sort-actions">
              <button type="button" disabled={index === 0} onClick={() => moveSort(index, -1)}>
                Move up
              </button>
              <button type="button" disabled={index === sorts.length - 1} onClick={() => moveSort(index, 1)}>
                Move down
              </button>
              <button type="button" onClick={() => setSorts(sorts.filter((sort) => sort.key !== key))}>
                Remove sort
              </button>
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          disabled={!availableSortField || sorts.length >= MAX_SORTS}
          onClick={() => {
            if (!availableSortField) return;
            setSorts([...sorts, {
              key: nextSortKey.current++,
              rule: { field: availableSortField.id, direction: "asc" },
            }]);
          }}
        >
          Add sort
        </button>
      </fieldset>
      <FilterBuilder filters={filters} fields={fields} onChange={setFilters} />
      <fieldset>
        <legend>Visible fields</legend>
        {fields.map((field) => (
          <label key={field.id}>
            <input
              name="visible"
              type="checkbox"
              value={field.id}
              defaultChecked={
                !Array.isArray(view.display.visibleFieldIds) ||
                view.display.visibleFieldIds.includes(field.id)
              }
            />
            {field.name}
          </label>
        ))}
      </fieldset>
    </ActionDialog>
  );
}
