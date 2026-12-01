import { useState } from 'react';
import { RequestState } from '../../../app/ui/RequestState';
import { displayDate } from '../../../app/ui/displayDate';
import { useResource } from '../../../client/useResource';

interface Assignment {
  id: string;
  title: string | null;
  groupName: string;
  dueAt: string;
}

export function RequiredReadingReports({ isOwner }: { isOwner: boolean }) {
  const reports = useResource<{ items: Assignment[] }>('/api/required-reading');
  const [selected, setSelected] = useState('');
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
            {selected ? <AcknowledgmentReport key={selected} assignmentId={selected} /> : null}
          </>
        ) : <p>No required reading assignments.</p>}
      </RequestState>
    </details>
  );
}

function AcknowledgmentReport({ assignmentId }: { assignmentId: string }) {
  const report = useResource<{ items: { name: string; acknowledged: boolean }[] }>(
    `/api/required-reading/${encodeURIComponent(assignmentId)}`,
  );
  return (
    <RequestState loading={report.loading} error={report.error} retry={report.reload}>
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
