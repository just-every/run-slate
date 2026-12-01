import { useEffect, useState } from "react";
import { Button } from "../../../../ui";
import { fieldView, recordView, type FieldDto, type QueryDto, type ViewDto } from "../../../../client/records";
import { errorMessage, mutate } from "../../../../client/transport";
import { useRecordReferences } from "../../../../client/useRecordReferences";
import { databaseAddress, recordAddress } from "../../../../shared/knowledge/addresses";
import { RecordLayouts } from "../../../databases/ui/workspace/RecordLayouts";
import { ViewCriteria } from "../../../databases/ui/workspace/ViewCriteria";
import type { BlockRenderProps, DatabaseViewBlockData } from "../types";
import { DatabaseViewDialog, type DatabaseViewDefinition } from "./DatabaseViewDialog";
import { useTaskPage } from "./TaskPageContext";

type ViewResult = QueryDto & { view: ViewDto; fields: FieldDto[] };
const ignore = () => {};
const refreshIntervalMs = 2000;
const requestTimeoutMs = 4500;

export function queryEmbeddedView(pageId: string, definition: DatabaseViewDefinition, signal?: AbortSignal) {
  const { databaseId, viewId, filters, sorts } = definition;
  return mutate<ViewResult>(
    `/api/databases/${encodeURIComponent(databaseId)}/views/${encodeURIComponent(viewId)}/query`,
    { pageId, filters, sorts }, "POST", signal,
  );
}

function LiveDatabaseView({ pageId, definition }: { pageId: string; definition: DatabaseViewDefinition }) {
  const [state, setState] = useState<{ result: ViewResult } | { error: unknown }>();
  const serialized = JSON.stringify(definition);
  useEffect(() => {
    const criteria = JSON.parse(serialized) as DatabaseViewDefinition;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      const start = performance.now();
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(requestTimeoutMs)]);
        const result = await queryEmbeddedView(pageId, criteria, signal);
        if (!controller.signal.aborted) setState({ result });
      } catch (error) {
        if (!controller.signal.aborted) setState({ error });
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(refresh, Math.max(0, refreshIntervalMs - (performance.now() - start)));
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [pageId, serialized]);

  if (!state) return <p className="px-3 py-2" role="status">Loading database view…</p>;
  if ("error" in state) return <p className="px-3 py-2" role="alert">{errorMessage(state.error)}</p>;
  return <DatabaseViewResults definition={definition} result={state.result} />;
}

function DatabaseViewResults({ definition, result }: { definition: DatabaseViewDefinition; result: ViewResult }) {
  const { databaseId, viewId } = definition;
  const { view, fields, records } = result;
  const visible = fields.filter(field =>
    !Array.isArray(view.display.visibleFieldIds) || view.display.visibleFieldIds.includes(field.id));
  const references = useRecordReferences(fields, records);
  return <>
    <div className="px-3 py-2">
      <a className="font-medium underline" href={databaseAddress(databaseId, viewId)}>{view.name}</a>
      <ViewCriteria
        view={{ filters: [...view.filters, ...(definition.filters ?? [])], sorts: definition.sorts ?? view.sorts }}
        fields={fields} canClear={false} onClear={ignore}
      />
    </div>
    {records.length === 0 ? <p className="px-3 pb-2 text-small text-ink-muted">No records match this view.</p> : null}
    <RecordLayouts
      references={references} view={view} query={result} rawFields={fields} rawRecords={records} canEditStructure={false}
      props={{
        fields: visible.map(fieldView),
        records: records.map(record => recordView(record, visible, references)),
        showRecordIcon: false,
        canEditRecords: false,
        recordLink: id => ({
          href: recordAddress(databaseId, id, viewId),
          onClick: ignore,
          "data-record-id": id,
        }),
        onValueChange: ignore,
        onEditValue: ignore,
        onOpenLink: id => {
          const url = references.get(id)?.url;
          if (url) window.location.assign(url);
        },
      }}
      onGroupMove={ignore} onHideEmpty={ignore} onCalculation={ignore} onCreateRequiredField={ignore}
    />
  </>;
}

export function DatabaseViewBlock({ block, canEdit, onChange }: BlockRenderProps<DatabaseViewBlockData>) {
  const pageId = useTaskPage()?.pageId;
  const [editing, setEditing] = useState(false);
  const { definition, sourceUnavailable, ...blockMetadata } = block;
  const activeDefinition = sourceUnavailable ? null : definition;
  return <section aria-label="Database view" className="my-2 min-w-0 rounded-card border border-line text-ui">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
      <span className="font-medium">Database view</span>
      {canEdit && pageId ? <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
        {activeDefinition ? "Edit database embed" : "Choose database view"}
      </Button> : null}
    </header>
    {pageId && activeDefinition ? <LiveDatabaseView key={JSON.stringify([pageId, activeDefinition])} pageId={pageId} definition={activeDefinition} />
      : <p className="px-3 py-2 text-small text-ink-muted">
        {sourceUnavailable ? "The saved view was unavailable during import. Choose a database view to reconnect this embed."
          : definition ? "Available on a page with access to the database." : "No database view selected."}
      </p>}
    {editing && canEdit && pageId ? <DatabaseViewDialog
      definition={activeDefinition}
      onClose={() => setEditing(false)}
      onSave={async next => {
        await queryEmbeddedView(pageId, next);
        onChange({ ...blockMetadata, definition: next });
      }}
    /> : null}
  </section>;
}
