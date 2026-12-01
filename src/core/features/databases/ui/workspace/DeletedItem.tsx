import { displayDate } from "../../../../app/ui/displayDate";
import { ApiError } from "../../../../client/transport";
import type { Resource } from "../../../../client/useResource";
import type { DeletedStructuredItem, StructuredTombstone } from "../../../../shared/api/structured-tombstone";

export function structuredDocument<T extends object>(resource: Resource<T | DeletedStructuredItem>) {
  const data = resource.data && !("tombstone" in resource.data) ? resource.data : undefined;
  const tombstone = resource.data && "tombstone" in resource.data ? resource.data.tombstone
    : resource.error instanceof ApiError && resource.error.code === "PAGE_ERASED"
      ? resource.error.details as StructuredTombstone : undefined;
  return { resource: { ...resource, data }, tombstone };
}

export function DeletedItem({ kind, deletedAt }: StructuredTombstone) {
  return (
    <div className="content-frame">
      <article className="main page-document" aria-label={`Deleted ${kind}`}>
        <h2>Deleted {kind}</h2>
        <p>Permanently deleted <time dateTime={deletedAt}>{displayDate(deletedAt, true, "UTC")} UTC</time>.</p>
      </article>
    </div>
  );
}
