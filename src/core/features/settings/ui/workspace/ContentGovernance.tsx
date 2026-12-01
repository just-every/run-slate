import { useRef, useState } from "react";
import { RequestState } from "../../../../app/ui/RequestState";
import { useResource } from "../../../../client/useResource";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { mutate, operationKey } from "../../../../client/transport";
import type { WorkspaceGovernance } from "../../../../shared/api/governance";

const controls = {
  containerCreation: "Create spaces",
  guestInvitations: "Invite guests",
  publicPublishing: "Publish public links",
  readableExport: "Export readable content",
  aiUse: "Use AI",
} satisfies Record<keyof WorkspaceGovernance, string>;
const capabilities = Object.keys(controls) as (keyof WorkspaceGovernance)[];

export function ContentGovernance({ canEdit, onSaved }: {
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const key = useRef("");
  const resource = useResource<{ policy: WorkspaceGovernance; revisionId: string }>("/api/governance/workspace");
  const policy = resource.data?.policy;
  return (
    <section aria-labelledby="content-governance">
      <h3 id="content-governance">Content governance</h3>
      <RequestState loading={resource.loading} error={resource.error} retry={resource.reload}>
        {policy && <>
          <dl className="settings-facts">
            {capabilities.map(capability => (
              <div key={capability}>
                <dt>{controls[capability]}</dt>
                <dd>{policy[capability] === "owners" ? "Workspace owners only" : "Members with access"}</dd>
              </div>
            ))}
          </dl>
          {canEdit && (
            <button className="secondary-button" onClick={() => { key.current = operationKey(); setEditing(true); }}>
              Edit content governance
            </button>
          )}
          {editing && (
            <ActionDialog title="Content governance" action="Save governance" onClose={() => setEditing(false)}
              onSubmit={async form => {
                await mutate("/api/governance/workspace", {
                  operationKey: key.current, expectedRevisionId: resource.data!.revisionId,
                  ...Object.fromEntries(capabilities.map(capability => [capability, form.get(capability)])),
                }, "PUT");
                resource.reload();
                onSaved();
              }}>
              {capabilities.map(capability => (
                <label key={capability}>
                  {controls[capability]}
                  <select name={capability} defaultValue={policy[capability]}>
                    <option value="members">Members with access</option>
                    <option value="owners">Workspace owners only</option>
                  </select>
                </label>
              ))}
              <p>These settings apply alongside existing permissions. AI also needs an enabled provider.</p>
            </ActionDialog>
          )}
        </>}
      </RequestState>
    </section>
  );
}
