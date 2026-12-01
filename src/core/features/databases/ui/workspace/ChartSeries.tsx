export function ChartSeries({ series, viewName, compact = false }: {
  series: { label: unknown; value: number | null }[];
  viewName: string;
  compact?: boolean;
}) {
  const max = series.reduce((largest, item) => Math.max(largest, Math.abs(item.value ?? 0)), 1);
  return (
    <figure aria-label="Chart of the current filtered view">
      {series.length === 0 ? <p>No records match this view.</p> : null}
      {series.map(item => (
        <div className={compact ? "my-2 grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] items-center gap-2 text-small" : "chart-row"}
          key={JSON.stringify(item.label)}>
          <span className={compact ? "break-words" : undefined}>
            {Array.isArray(item.label) ? item.label.join(", ") : item.label == null ? "No value" : String(item.label)}
          </span>
          <span className="chart-bar" aria-hidden="true" style={{ width: `${(Math.abs(item.value ?? 0) / max) * 100}%` }} />
          <strong>{item.value == null ? "No value" : item.value.toLocaleString()}</strong>
        </div>
      ))}
      <figcaption className={compact ? "text-small text-ink-muted" : undefined}>
        Source view: <strong>{viewName}</strong>.{compact ? null : " Uses this saved view’s filters. Values come from the current permitted records."}
      </figcaption>
    </figure>
  );
}
