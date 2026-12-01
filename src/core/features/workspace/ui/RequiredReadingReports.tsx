import { useState } from 'react';
import { RequestState } from '../../../app/ui/RequestState';
import { displayDate } from '../../../app/ui/displayDate';
import { errorMessage, mutate, operationKey } from '../../../client/transport';
import { useResource } from '../../../client/useResource';

interface Assignment {
  id: string;
  title: string | null;
  groupName: string;
  dueAt: string;
  remindersPaused: boolean;
}

export function RequiredReadingReports({ isOwner }: { isOwner: boolean }) {
  const reports = useResource<{ items: Assignment[] }>('/api/required-reading');
  const [selected, setSelected] = useState('');
  const assignment = reports.data?.items.find(item => item.id === selected);
  if (!isOwner && !reports.data?.items.length) return null;
  return (
    <details>
      <summary>Required reading reports</summary>
      <RequestState loading={reports.loading} error={reports.error} retry={reports.reload}>
        {reports.data?.items.length ? (
          <>
            <label>
              Assignment
              <select value={selected} onChange={event => setSelected(event.target.value)}>
                <option value="">Choose an assignment</option>
                {reports.data.items.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.title ?? 'Restricted page'} · {item.groupName} · Due {displayDate(item.dueAt, true)}
                  </option>
                ))}
              </select>
            </label>
            {assignment ? <AcknowledgmentReport key={selected} assignment={assignment} isOwner={isOwner}
              onResume={reports.reload} /> : null}
          </>
        ) : <p>No required reading assignments.</p>}
      </RequestState>
    </details>
  );
}

function AcknowledgmentReport({ assignment, isOwner, onResume }: {
  assignment: Assignment;
  isOwner: boolean;
  onResume: () => Promise<unknown>;
}) {
  const path = `/api/required-reading/${encodeURIComponent(assignment.id)}`;
  const report = useResource<{ items: { name: string; acknowledged: boolean }[] }>(
    path,
  );
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<unknown>();

  async function resume() {
    setResuming(true);
    setError(undefined);
    try {
      await mutate(`${path}/resume-reminders`, { operationKey: operationKey() });
      await onResume();
    } catch (cause) {
      setError(cause);
    } finally {
      setResuming(false);
    }
  }

  return (
    <RequestState loading={report.loading} error={report.error} retry={report.reload}>
      {assignment.remindersPaused ? (
        <>
          <p>Pending reminders are paused after restore. Invite members back before resuming.</p>
          {isOwner && assignment.title !== null ? (
            <button type="button" className="text-button" disabled={resuming} onClick={() => void resume()}>
              {resuming ? 'Resuming…' : 'Resume pending reminders'}
            </button>
          ) : null}
          {error ? <p role="alert">{errorMessage(error)}</p> : null}
        </>
      ) : null}
      <table aria-label="Acknowledgment status">
        <thead><tr><th scope="col">Member</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {report.data?.items.map(({ name, acknowledged }, index) => (
            <tr key={index}><td>{name}</td><td>{acknowledged ? 'Acknowledged' : 'Pending'}</td></tr>
          ))}
        </tbody>
      </table>
      {report.data?.items.length === 0 ? <p>No recipients remain in this assignment.</p> : null}
    </RequestState>
  );
}
