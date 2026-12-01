import { useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import type { DatabaseDto, ViewDto } from "../../../../client/records";
import { errorMessage } from "../../../../client/transport";
import { useResource } from "../../../../client/useResource";
import { SortBuilder } from "../../../databases/ui/workspace/SortBuilder";
import { FilterBuilder, type FilterValue } from "../../../databases/ui/workspace/FilterBuilder";
import type { DatabaseViewBlockData } from "../types";

export type DatabaseViewDefinition = NonNullable<DatabaseViewBlockData["definition"]>;

export function DatabaseViewDialog({ definition, onSave, onClose }: {
  definition: DatabaseViewBlockData["definition"];
  onSave: (definition: DatabaseViewDefinition) => Promise<void>;
  onClose: () => void;
}) {
  const [databaseId, setDatabaseId] = useState(definition?.databaseId ?? "");
  const [viewId, setViewId] = useState(definition?.viewId ?? "");
  const [filters, setFilters] = useState<FilterValue[]>(definition?.filters ?? []);
  const [sorts, setSorts] = useState<ViewDto["sorts"] | undefined>(definition?.sorts);
  const databases = useResource<{ items: { id: string; title: string }[] }>("/api/databases");
  const database = useResource<DatabaseDto>(databaseId ? `/api/databases/${encodeURIComponent(databaseId)}` : null);
  const fields = database.data?.fields ?? [];
  const views = database.data?.views ?? [];
  const selected = views.find(view => view.id === viewId);
  const error = databases.error ?? database.error;
  const validSorts = sorts?.every(({ field }) => field === "$title" || fields.some(item => item.id === field)) ?? true;
  return <ActionDialog title="Database embed settings" action="Save embed" onClose={onClose}
    submitDisabled={!selected || !validSorts} onSubmit={async () => {
      await onSave({ databaseId, viewId, filters, ...(sorts === undefined ? {} : { sorts }) });
    }}>
    <label>
      Database
      <select aria-label="Database" required value={databaseId} onChange={event => {
        setDatabaseId(event.target.value);
        setViewId("");
        setFilters([]);
        setSorts(undefined);
      }}>
        <option value="">Choose a database</option>
        {databases.data?.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </label>
    <label>
      Saved view
      <select aria-label="Saved view" required value={viewId} onChange={event => setViewId(event.target.value)} disabled={!views.length}>
        <option value="">Choose a view</option>
        {views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
      </select>
    </label>
    {databases.loading || database.loading ? <p role="status">Loading databases and views…</p> : null}
    {error ? <p role="alert">{errorMessage(error)}</p> : null}
    {database.data && views.length === 0 ? <p>This database has no saved views.</p> : null}
    {selected ? <fieldset key={databaseId}>
      <legend>Embed criteria</legend>
      <label>
        Sorting
        <select aria-label="Sorting" value={sorts === undefined ? "saved" : "custom"}
          onChange={event => setSorts(event.target.value === "saved" ? undefined : [...selected.sorts])}>
          <option value="saved">Use saved view sorting</option>
          <option value="custom">Use embed sorting</option>
        </select>
      </label>
      {sorts && <SortBuilder fields={fields} sorts={sorts} onChange={setSorts} />}
      <FilterBuilder filters={filters} fields={fields} onChange={setFilters} />
    </fieldset> : null}
  </ActionDialog>;
}
