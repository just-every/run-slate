import { ActionDialog } from '../../../app/ui/ActionDialog';
import { RequestState } from '../../../app/ui/RequestState';
import { mutate, operationKey } from '../../../client/transport';
import { useResource } from '../../../client/useResource';

export function AssignRequiredReading({
  pageId, onClose, onAssigned,
}: {
  pageId: string;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const groups = useResource<{ items: { id: string; name: string; memberIds: string[] }[] }>('/api/groups');
  const available = groups.data?.items.filter(group => group.memberIds.length) ?? [];
  return (
    <ActionDialog
      title="Assign required reading"
      action="Assign reading"
      onClose={onClose}
      submitDisabled={!available.length || !!groups.error || groups.loading}
      onSubmit={async form => {
        await mutate('/api/required-reading', {
          operationKey: operationKey(),
          pageId,
          groupId: String(form.get('group')),
          days: Number(form.get('days')),
        });
        onAssigned();
      }}
    >
      <RequestState loading={groups.loading} error={groups.error} retry={groups.reload}>
        {available.length ? (
          <>
            <p>Group members need access to this page. Anyone who hasn’t acknowledged by the deadline gets one inbox reminder.</p>
            <label>
              Group
              <select name="group" required defaultValue="">
                <option value="" disabled>Choose a group</option>
                {available.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
            </label>
            <label>
              Days to acknowledge
              <input name="days" type="number" required min={1} max={365} defaultValue={7} />
            </label>
          </>
        ) : <p>Create a group with members in Settings to assign required reading.</p>}
      </RequestState>
    </ActionDialog>
  );
}
