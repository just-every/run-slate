import { useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { RequestState } from "../../../../app/ui/RequestState";
import type { DatabaseDto } from "../../../../client/records";
import { useResource } from "../../../../client/useResource";
import { Button } from "../../../../ui";
import {
  chartCalculations,
  dashboardDefinitionSchema,
  dashboardTileLimit,
  type DashboardDefinition,
  type DashboardTile,
} from "../../dashboard-definition";

type DatabaseChoice = { id: string; title: string };

function TileFields({ tile, databases, onChange }: {
  tile: DashboardTile;
  databases: DatabaseChoice[];
  onChange: (tile: DashboardTile) => void;
}) {
  const databaseId = tile.sourceUnavailable ? "" : tile.databaseId;
  const source = useResource<DatabaseDto>(databaseId ? `/api/databases/${encodeURIComponent(databaseId)}` : null);
  const fields = source.data?.fields ?? [];
  return <>
    <label>Database
      <select value={databaseId} required={!tile.sourceUnavailable} onChange={event => {
        const next = { ...tile, databaseId: event.target.value, viewId: "", dateField: "", sourceUnavailable: undefined };
        onChange(next.kind === "chart" ? { ...next, group: "", numeric: undefined, calculation: "count" } : next);
      }}>
        <option value="">{tile.sourceUnavailable ? "Choose a replacement database" : "Choose database"}</option>
        {databaseId && !databases.some(database => database.id === databaseId)
          ? <option value={databaseId}>Unavailable database</option> : null}
        {databases.map(database => <option key={database.id} value={database.id}>{database.title}</option>)}
      </select>
    </label>
    <RequestState loading={source.loading} error={source.error} retry={source.reload}>
      {source.data ? <>
        <label>Saved view
          <select value={tile.viewId} required onChange={event => onChange({ ...tile, viewId: event.target.value })}>
            <option value="">Choose view</option>
            {source.data.views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
          </select>
        </label>
        <label>Date field
          <select value={tile.dateField} required onChange={event => onChange({ ...tile, dateField: event.target.value })}>
            <option value="">Choose date field</option>
            {fields.filter(field => field.type === "date").map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
          </select>
        </label>
        {tile.kind === "chart" ? <>
          <label>Group
            <select value={tile.group} required onChange={event => onChange({ ...tile, group: event.target.value })}>
              <option value="">Choose grouping field</option>
              {fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
            </select>
          </label>
          <label>Measure
            <select value={tile.numeric ?? ""} onChange={event => onChange({
              ...tile, numeric: event.target.value || undefined, calculation: event.target.value ? tile.calculation : "count",
            })}>
              <option value="">Record count</option>
              {fields.filter(field => ["number", "formula", "rollup"].includes(field.type))
                .map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
            </select>
          </label>
          <label>Calculation
            <select value={tile.calculation} disabled={!tile.numeric} onChange={event => onChange({
              ...tile, calculation: chartCalculations[event.target.selectedIndex],
            })}>
              {chartCalculations.map(calculation => <option key={calculation}>{calculation}</option>)}
            </select>
          </label>
        </> : null}
      </> : null}
    </RequestState>
  </>;
}

export function DashboardDialog({ definition, onSave, onClose }: {
  definition: DashboardDefinition;
  onSave: (definition: DashboardDefinition) => Promise<void>;
  onClose: () => void;
}) {
  const databases = useResource<{ items: DatabaseChoice[] }>("/api/databases");
  const [draft, setDraft] = useState(() => definition.tiles.map(tile => ({ key: crypto.randomUUID(), tile })));
  function add(kind: DashboardTile["kind"]) {
    const source = { databaseId: "", viewId: "", dateField: "" };
    const tile: DashboardTile = kind === "chart"
      ? { ...source, kind, group: "", calculation: "count" }
      : { ...source, kind };
    setDraft(items => [...items, { key: crypto.randomUUID(), tile }]);
  }
  return (
    <ActionDialog title="Edit database dashboard" action="Save dashboard" onClose={onClose}
      onSubmit={async () => {
        const parsed = dashboardDefinitionSchema.safeParse({ tiles: draft.map(item => item.tile) });
        if (!parsed.success) throw new Error("Choose a database, saved view and date field for every tile, and a grouping field for each chart.");
        await onSave(parsed.data);
      }}>
      <RequestState loading={databases.loading} error={databases.error} retry={databases.reload} />
      {draft.map(({ key, tile }, index) => (
        <fieldset key={key} className="rounded-card border border-line p-3">
          <legend className="px-1 text-ui font-medium">{tile.kind === "chart" ? "Chart" : "Saved view"} {index + 1}</legend>
          <TileFields tile={tile} databases={databases.data?.items ?? []} onChange={next => {
            setDraft(items => items.map(item => item.key === key ? { ...item, tile: next } : item));
          }} />
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(items => items.filter(item => item.key !== key))}>Remove tile</Button>
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" disabled={draft.length >= dashboardTileLimit} onClick={() => add("chart")}>Add chart</Button>
        <Button type="button" size="sm" variant="secondary" disabled={draft.length >= dashboardTileLimit} onClick={() => add("view")}>Add saved view</Button>
      </div>
    </ActionDialog>
  );
}
