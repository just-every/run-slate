import { useEffect, useState } from "react";
import { RequestState } from "../../../../app/ui/RequestState";
import { fieldView, recordView } from "../../../../client/records";
import { useRecordReferences } from "../../../../client/useRecordReferences";
import { request } from "../../../../client/transport";
import { useResource } from "../../../../client/useResource";
import { databaseAddress, pageAddress, recordAddress } from "../../../../shared/knowledge/addresses";
import { Button } from "../../../../ui";
import { ChartSeries } from "../../../databases/ui/workspace/ChartSeries";
import { RecordLayouts } from "../../../databases/ui/workspace/RecordLayouts";
import { dashboardRangeSchema, type DashboardDefinition, type DashboardRange } from "../../dashboard-definition";
import type { DashboardTileResult } from "../../dashboard-query";
import type { DashboardBlockData } from "../types";
import { DashboardDialog } from "./DashboardDialog";
import { useTaskPage } from "./TaskPageContext";

const noop = () => {};
const refreshEveryMs = 4_000;

function SavedViewTile({ databaseId, result }: Extract<DashboardTileResult, { kind: "view" }>) {
  const { fields, records, view } = result;
  const visible = view.display.visibleFieldIds;
  const shown = fields.filter(field => !Array.isArray(visible) || visible.includes(field.id));
  const references = useRecordReferences(shown, records);
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <a className="break-words font-medium text-accent underline" href={databaseAddress(databaseId, view.id)}>{view.name}</a>
      {view.layout !== "table" || records.length === 0
        ? <p className="text-small text-ink-muted">{records.length} {records.length === 1 ? "record" : "records"}</p>
        : null}
    </div>
    {records.length ? <RecordLayouts
      view={view}
      canEditStructure={false}
      query={result}
      rawFields={fields}
      rawRecords={records}
      props={{
        fields: shown.map(fieldView),
        records: records.map(record => recordView(record, shown, references)),
        showRecordIcon: false,
        canEditRecords: false,
        embedded: true,
        recordLink: id => ({ href: recordAddress(databaseId, id, view.id), onClick: noop, "data-record-id": id }),
        onOpenLink: id => window.location.assign(references.get(id)?.url ?? pageAddress(id)),
        onNewRecord: noop,
        onValueChange: noop,
        onEditValue: noop,
      }}
      onGroupMove={noop}
      onHideEmpty={noop}
      onCalculation={noop}
      onCreateRequiredField={noop}
    /> : <p className="mt-2 text-small">No records match this view.</p>}
  </>;
}

export function DashboardBlock({ block, canEdit, onSave }: {
  block: DashboardBlockData;
  canEdit: boolean;
  onSave?: (blockId: string, definition: DashboardDefinition, expectedRevisionId: string) => Promise<void>;
}) {
  const page = useTaskPage();
  const [editRevision, setEditRevision] = useState<string>();
  const [range, setRange] = useState<DashboardRange>({});
  const [rangeError, setRangeError] = useState<string>();
  const params = new URLSearchParams();
  if (page?.revisionId) params.set("revision", page.revisionId);
  if (range.from) params.set("from", range.from);
  if (range.to) params.set("to", range.to);
  const configured = block.definition.tiles.length > 0;
  const path = page && page.revisionId !== "" && configured
    ? `/api/pages/${encodeURIComponent(page.pageId)}/dashboards/${encodeURIComponent(block.id)}?${params}`
    : null;
  const data = useResource<{ tiles: DashboardTileResult[] }>(path);
  const { read } = data;
  useEffect(() => {
    if (!path) return;
    let refreshing = false;
    const timer = window.setInterval(async () => {
      if (document.hidden || refreshing) return;
      refreshing = true;
      try {
        await read(signal => request(path, { signal }));
      } finally {
        refreshing = false;
      }
    }, refreshEveryMs);
    return () => window.clearInterval(timer);
  }, [path, read]);
  return (
    <section aria-label="Database dashboard" className="my-2 min-w-0 rounded-card border border-line bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <p className="font-medium">Database dashboard</p>
        {canEdit && onSave ? <Button type="button" size="sm" variant="ghost" disabled={!block.copyRevisionId || page?.revisionId === ""}
          onClick={() => setEditRevision(block.copyRevisionId)}>Edit dashboard</Button> : null}
      </header>
      {!page ? <p className="p-3 text-small text-ink-muted">This dashboard runs on a page.</p>
        : !configured ? <p className="p-3 text-small text-ink-muted">No dashboard tiles yet.</p>
        : <div className="min-w-0 space-y-3 p-3">
          <form className="flex flex-wrap items-end gap-2" aria-label="Dashboard date range" onSubmit={event => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const parsed = dashboardRangeSchema.safeParse({ from: values.get("from") || undefined, to: values.get("to") || undefined });
            setRangeError(parsed.success ? undefined : parsed.error.issues[0].message);
            if (parsed.success) {
              if (range.from === parsed.data.from && range.to === parsed.data.to) void data.reload();
              else setRange(parsed.data);
            }
          }} onReset={() => {
            setRangeError(undefined);
            setRange({});
          }}>
            <label className="grid gap-1 text-small">From<input type="date" name="from" /></label>
            <label className="grid gap-1 text-small">Through<input type="date" name="to" /></label>
            <Button type="submit" size="sm" variant="secondary">Apply range</Button>
            <Button type="reset" size="sm" variant="ghost">Clear range</Button>
          </form>
          <p className="text-small text-ink-muted">Dates use UTC.</p>
          {rangeError ? <p role="alert" className="text-small text-danger">{rangeError}</p> : null}
          <RequestState loading={data.loading} error={data.error} retry={data.reload}>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3">
              {data.data?.tiles.map((tile, index) => (
                <article key={index} className="min-w-0 overflow-hidden rounded-card border border-line p-3">
                  {tile.kind === "chart" ? <>
                    <h3 className="break-words text-ui font-medium">{tile.title}</h3>
                    <ChartSeries {...tile.chart} compact />
                  </> : tile.kind === "view" ? <SavedViewTile {...tile} />
                    : <p className="text-small text-ink-muted">Tile source is unavailable.</p>}
                </article>
              ))}
            </div>
          </RequestState>
        </div>}
      {editRevision && onSave ? <DashboardDialog definition={block.definition}
        onSave={definition => onSave(block.id, definition, editRevision)} onClose={() => setEditRevision(undefined)} /> : null}
    </section>
  );
}
