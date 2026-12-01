import { Link } from "@tanstack/react-router";
import {useWorkspace} from "../../../../app/ui/WorkspaceContext";
import { useEffect, useState } from "react";
import { useResource } from "../../../../client/useResource";
import { RequestState } from "../../../../app/ui/RequestState";
import { errorMessage, request } from "../../../../client/transport";
import { RuleForm } from "./RuleForm";
import type { RuleRow } from "./automationTypes";
export function AutomationWorkspace({sourceId}:{sourceId?:string}={}) {
  const {workspace}=useWorkspace();
  const sourceOnly=workspace.data?.policies["automation.scope.v1"] === "source";
  const rules = useResource<{ items: RuleRow[] }>("/api/automation");
  const [editing, setEditing] = useState<RuleRow | "new" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    const timer = setInterval(() => { void rules.reload(); }, 4000);
    return () => clearInterval(timer);
  }, [rules.reload]);
  return (
    <section className="settings-panel">
      <h2>Let the routine run.</h2>
      {!sourceOnly || sourceId ? <button onClick={() => setEditing("new")}>New automation</button>:<p>Create and review source automations from a database’s toolbar.</p>}
      <RequestState
        loading={rules.loading}
        error={rules.error}
        retry={rules.reload}
      >
        <ul className="settings-list">
          {rules.data?.items.filter(rule=>sourceId ? rule.source_database_id===sourceId : !sourceOnly).map((rule) => (
            <li key={rule.id}>
              <div>
                <strong>{rule.name}</strong>
                <p>
                  {rule.disabled_at ? "Disabled" : "Enabled"} ·{" "}
                  {rule.scope === "source"
                    ? "Database"
                    : rule.scope === "container"
                      ? "Space"
                      : "Workspace"}
                  {JSON.parse(rule.trigger_json).event === "webhook" ? " · Signed webhook" : ""}
                </p>
                {rule.disabled_reason ? <p role="status">{rule.disabled_reason}</p> : null}
                {rule.latestFailure ? <p role="status">
                  {rule.latestFailure.state === "error" ? "Error · Retry pending" : "Failed run"}
                  {` · ${new Date(rule.latestFailure.createdAt).toLocaleString()}`}
                  {rule.latestFailure.message ? ` · ${rule.latestFailure.message}` : ""}
                </p> : null}
              </div>
              {JSON.parse(rule.trigger_json).event === "webhook"
                ? <WebhookConnection key={rule.revision_id} id={rule.id} /> : null}
              <button onClick={() => setEditing(rule)}>Edit</button>
              <button
                onClick={() =>
                  setSelected(selected === rule.id ? null : rule.id)
                }
              >
                Run log
              </button>
            </li>
          ))}
        </ul>
        {rules.data?.items.length === 0 ? (
          <p>
            No automations yet. Start with a recurring action you already trust.
          </p>
        ) : null}
      </RequestState>
      {selected ? <AutomationRunLog id={selected} /> : null}
      {editing ? (
        <RuleForm
          sourceId={sourceId}
          sourceOnly={sourceOnly}
          rule={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={rules.reload}
        />
      ) : null}
    </section>
  );
}

function WebhookConnection({ id }: { id: string }) {
  const [credential, setCredential] = useState<{ url: string; secret: string }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  return credential ? (
    <div>
      <label>Webhook URL<input readOnly value={credential.url} /></label>
      <label>Signing secret<input readOnly autoComplete="off" value={credential.secret} /></label>
      <p>Update the sender’s secret after saving changes to this rule.</p>
      <button type="button" onClick={() => setCredential(undefined)}>Hide webhook connection</button>
    </div>
  ) : (
    <div>
      <button type="button" disabled={loading} onClick={async () => {
        setLoading(true);
        setError(undefined);
        try {
          const { path, secret } = await request<{ path: string; secret: string }>(
            `/api/automation/${id}/webhook-credentials`, { method: "POST" },
          );
          setCredential({ url: new URL(path, window.location.origin).href, secret });
        } catch (cause) {
          setError(cause);
        } finally {
          setLoading(false);
        }
      }}>Show webhook connection</button>
      {error ? <p role="alert">{errorMessage(error)}</p> : null}
    </div>
  );
}

const webhookRejectionLabel = {
  unsigned: "Missing signature",
  "invalid-signature": "Invalid signature",
  replayed: "Replayed delivery",
};

function AutomationRunLog({ id }: { id: string }) {
  const { localDevelopment } = useWorkspace();
  const resource = useResource<{
    items: {
      id: string;
      state: string;
      created_at: string;
      queued_at?: string;
      actor: {id: string; name: string};
      trigger: {event?: string; key?: string};
      records: {id: string; title: string}[];
      detail: {message?: string; reason?: string};
      started_at?: string;
      finished_at?: string;
      receipts?: { actionIndex: number; targetId: string; state: string }[];
    }[];
    webhookRejections?: { hour: string; reason: keyof typeof webhookRejectionLabel; lastAt: string; count: number }[];
  }>(`/api/automation/${id}/runs`);
  useEffect(() => {
    // A new run may be enqueued after this log first opens.
    if (resource.loading) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await resource.reload();
      if (active) timer = setTimeout(poll, 4000);
    };
    timer = setTimeout(poll, 4000);
    return () => { active = false; clearTimeout(timer); };
  }, [resource.reload, resource.loading]);
  return (
    <section>
      <h3>Run log</h3>
      {localDevelopment ? <p>A confirmed Notify people action queues an in-app notification. No email is sent on this computer. Selected recipients can open their Slate Inbox after delivery; confirmation does not mean they have read it.</p> : null}
      <RequestState
        loading={resource.loading}
        error={resource.error}
        retry={resource.reload}
      >
        <ol className="settings-list">
          {resource.data?.items.map((run) => (
            <li key={run.id}>
              <div>
                <strong>{run.state.replaceAll("-", " ")}</strong>
                <p>Trigger: {run.trigger.event?.replaceAll("-", " ") ?? "Configuration change"} · Actor: {run.actor.name}</p>
                <p>Recorded {new Date(run.created_at).toLocaleString()}</p>
                <p>
                  {run.started_at
                    ? new Date(run.started_at).toLocaleString()
                    : "Waiting to start"}
                  {run.finished_at
                    ? ` · Finished ${new Date(run.finished_at).toLocaleString()}`
                    : ""}
                </p>
                {run.detail.message || run.detail.reason ? (
                  <p role="status">{run.detail.message || run.detail.reason}</p>
                ) : null}
                {run.state === "error" ? <p role="status">Retry pending; committed actions will not repeat.</p> : null}
                <p>Touched records: {run.records.length ? run.records.map((record, index) => <span key={record.id}>
                  {index ? ", " : ""}<Link to="/app/pages/$pageId" params={{pageId: record.id}}>{record.title}</Link>
                </span>) : "None currently readable"}</p>
                <ul>
                  {run.receipts?.map((receipt, index) => (
                    <li key={index}>
                      Action {receipt.actionIndex + 1}: {receipt.state}
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ol>
        {resource.data?.items.length === 0 ? (
          <p>No recorded runs for this automation.</p>
        ) : null}
        {resource.data?.webhookRejections?.length ? (
          <section>
            <h4>Rejected webhook deliveries</h4>
            <ul>
              {resource.data.webhookRejections.map(entry => (
                <li key={`${entry.hour}:${entry.reason}`}>
                  {webhookRejectionLabel[entry.reason]} · {entry.count} · Last seen {new Date(entry.lastAt).toLocaleString()}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </RequestState>
    </section>
  );
}
