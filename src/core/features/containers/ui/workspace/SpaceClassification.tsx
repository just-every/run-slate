import { useRef, useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { mutate, operationKey } from "../../../../client/transport";
import type { SpaceGovernance } from "../../../../shared/api/governance";
import type { Container } from "./ContainerWorkspace";

export function SpaceClassification({ container, canEdit, onSaved }: {
  container: Container;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [classification, setClassification] = useState<SpaceGovernance["classification"]>("standard");
  const key = useRef("");
  const policy = container.governance;
  if (!policy || container.visibility === "personal") return null;
  return (
    <section aria-labelledby="space-classification">
      <h5 id="space-classification">Classification</h5>
      <p>{policy.classification === "confidential" ? "Confidential" : "Standard"}</p>
      {policy.classification === "confidential" && (
        <p>Public links {policy.publicLinksException ? "follow workspace and space settings" : "are blocked"}. AI {policy.aiException ? "follows workspace settings" : "is blocked"}.</p>
      )}
      {canEdit && (
        <button className="secondary-button" onClick={() => {
          key.current = operationKey();
          setClassification(policy.classification);
          setEditing(true);
        }}>Edit classification</button>
      )}
      {editing && (
        <ActionDialog title="Space classification" action="Save classification" onClose={() => setEditing(false)}
          onSubmit={async form => {
            await mutate(`/api/governance/spaces/${container.id}`, {
              operationKey: key.current, expectedRevisionId: container.revisionId, classification,
              publicLinksException: form.has("publicLinksException"), aiException: form.has("aiException"),
            }, "PUT");
            onSaved();
          }}>
          <label>
            Classification
            <select value={classification} onChange={event => setClassification(event.target.value === "confidential" ? "confidential" : "standard")}>
              <option value="standard">Standard</option>
              <option value="confidential">Confidential</option>
            </select>
          </label>
          {classification === "confidential" && (
            <>
              <p>Confidential blocks public links and AI by default. Blocking public links revokes existing links in this space.</p>
              <label><input type="checkbox" name="publicLinksException" defaultChecked={policy.publicLinksException} /> Allow public links in this Confidential space</label>
              <label><input type="checkbox" name="aiException" defaultChecked={policy.aiException} /> Allow AI in this Confidential space</label>
            </>
          )}
        </ActionDialog>
      )}
    </section>
  );
}
