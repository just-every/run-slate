import { RequestState } from "../../../../app/ui/RequestState";
import { useResource } from "../../../../client/useResource";
import { databaseAddress } from "../../../../shared/knowledge/addresses";
import type { ReviewTarget } from "../../../page-status/request-types";
import type { Action, RuleDraft } from "./automationTypes";

export const newReviewAction = { type: "request-review", dueInDays: 7, note: "" } as const;

export function WebhookRuleFields({ draft, onChange }: { draft: RuleDraft; onChange: (draft: RuleDraft) => void }) {
  const webhook = draft.trigger.webhook!;
  const action: Action = draft.actions[0] ?? newReviewAction;
  const { scope, sourceDatabaseId, containerId } = draft;
  const pages = useResource<{ items: { id: string; title: string; href: string; containerLabel: string }[] }>(
    scope === "site" || (scope === "source" && sourceDatabaseId)
      ? "/api/pages"
      : containerId ? `/api/pages?containerId=${encodeURIComponent(containerId)}` : null,
  );
  const targets = useResource<{ items: ReviewTarget[] }>(
    webhook.pageId ? `/api/status/requests/page/${encodeURIComponent(webhook.pageId)}/targets` : null,
  );
  const choices = pages.data?.items.filter(page => scope !== "source" ||
    (sourceDatabaseId && page.href.startsWith(`${databaseAddress(sourceDatabaseId)}/records/`)));
  const selectedTarget = targets.data?.items.find(item => item.kind === action.assigneeKind && item.id === action.assigneeId);
  return (
    <>
      <label>
        Webhook event
        <input required pattern="[a-z0-9][a-z0-9._\-]{0,79}" value={webhook.eventName} onChange={event =>
          onChange({ ...draft, trigger: { event: "webhook", webhook: { ...webhook, eventName: event.target.value } } })
        } />
      </label>
      <p className="muted">Use <code>pull-request-merged</code> for GitHub merges, or match a custom JSON <code>event</code> value.</p>
      <h3>Request review</h3>
      <RequestState loading={pages.loading} error={pages.error} retry={pages.reload}>
        <label>
          Page to review
          <select required value={webhook.pageId} onChange={event => onChange({
            ...draft, trigger: { event: "webhook", webhook: { ...webhook, pageId: event.target.value } },
            actions: [{ ...action, assigneeKind: undefined, assigneeId: undefined }],
          })}>
            <option value="" disabled>Choose a page</option>
            {choices?.map(page => <option key={page.id} value={page.id}>
              {scope === "site" && page.containerLabel ? `${page.title} · ${page.containerLabel}` : page.title}
            </option>)}
          </select>
        </label>
      </RequestState>
      <RequestState loading={targets.loading} error={targets.error} retry={targets.reload}>
        <label>
          Reviewer
          <select required disabled={!webhook.pageId} value={selectedTarget ? `${selectedTarget.kind}:${selectedTarget.id}` : ""} onChange={event => {
            const target = targets.data?.items.find(item => `${item.kind}:${item.id}` === event.target.value);
            if (target) onChange({ ...draft, actions: [{ ...action, assigneeKind: target.kind, assigneeId: target.id }] });
          }}>
            <option value="" disabled>Choose a member or group</option>
            {targets.data?.items.map(target => <option key={`${target.kind}:${target.id}`} value={`${target.kind}:${target.id}`}>
              {target.name}{target.kind === "group" ? " (group)" : ""}
            </option>)}
          </select>
        </label>
      </RequestState>
      <label>
        Due in days
        <input required type="number" min={1} max={365} value={action.dueInDays ?? ""} onChange={event =>
          onChange({ ...draft, actions: [{ ...action, dueInDays: event.target.valueAsNumber || undefined }] })
        } />
      </label>
      <label>
        Review note
        <textarea maxLength={4000} value={action.note ?? ""} onChange={event =>
          onChange({ ...draft, actions: [{ ...action, note: event.target.value }] })
        } />
      </label>
    </>
  );
}
