import { useState } from "react";
import { RequestState } from "../../../app/ui/RequestState";
import { useResource } from "../../../client/useResource";
import { displayRevisionTime } from "./revision-time";
import type { RecordHistoryEntry } from "./types";

const originLabels: Record<string, string> = {
  "containers.create": "Created space",
  "containers.update": "Edited space",
  "containers.archive": "Archived space",
  "containers.restore": "Restored space",
  "containers.home": "Changed space home",
  "container.access-settings": "Changed access settings",
  "imports.publish": "Imported space",
  "templates.save": "Saved template",
  "templates.archive": "Archived template",
  "templates.restore": "Restored template",
  "templates.delete": "Deleted template",
  "templates.move": "Moved template",
  "templates.duplicate": "Duplicated template",
  "comments.create": "Added comment",
  "comments.reply": "Replied to thread",
  "comments.edit": "Edited comment",
  "comments.delete": "Deleted comment",
  "comments.resolve": "Changed thread status",
  "comments.resolve-all": "Resolved thread",
};

export function RecordHistory({ path, title, revisionId }: { path: string; title: string; revisionId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="record-history" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open ? <HistoryList key={revisionId} path={path} /> : null}
    </details>
  );
}

function HistoryList({ path }: { path: string }) {
  const history = useResource<{ items: RecordHistoryEntry[] }>(path);
  return (
    <RequestState loading={history.loading} error={history.error} retry={history.reload}>
      {history.data?.items.length ? (
        <ol className="history-list">
          {history.data.items.map(item => (
            <li key={item.id}>
              <time dateTime={item.createdAt}>{displayRevisionTime(item.createdAt)}</time>
              <span>{item.authorDisplayName} · {Object.hasOwn(originLabels, item.origin) ? originLabels[item.origin] : "Unknown origin"}</span>
              {item.ordinal !== null ? <span>Version {item.ordinal}</span> : null}
            </li>
          ))}
        </ol>
      ) : <p className="muted">No revisions have been recorded.</p>}
    </RequestState>
  );
}
