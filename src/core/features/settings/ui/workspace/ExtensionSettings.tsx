import { useState } from 'react';
import { ActionDialog } from '../../../../app/ui/ActionDialog';
import { RequestState } from '../../../../app/ui/RequestState';
import { mutate, operationKey } from '../../../../client/transport';
import { useResource } from '../../../../client/useResource';

const settingsPath = '/api/search/extension/settings';

export function ExtensionSettings() {
  const resource = useResource<{ origins: string[]; revisionId: string | null }>(settingsPath);
  const [editing, setEditing] = useState(false);
  const settings = resource.data;
  return (
    <section aria-label="Browser extension">
      <h3>Browser extension</h3>
      <p>Slate Search uses the current tab’s title for suggestions when a member opens the extension on one of these sites.</p>
      <RequestState loading={resource.loading} error={resource.error} retry={resource.reload}>
        {settings ? <>
          {settings.origins.length
            ? <ul>{settings.origins.map(origin => <li key={origin}>{origin}</li>)}</ul>
            : <p className="muted">No sites are allowed for suggestions.</p>}
          <button type="button" className="secondary-button" onClick={() => setEditing(true)}>Edit allowed sites</button>
          {editing ? <ActionDialog
            title="Sites allowed for suggestions"
            action="Save allowed sites"
            onClose={() => setEditing(false)}
            onSubmit={async form => {
              const origins = String(form.get('origins')).split('\n').map(line => line.trim()).filter(Boolean);
              await mutate(settingsPath, { operationKey: operationKey(), expectedRevisionId: settings.revisionId, origins }, 'PUT');
              await resource.reload();
            }}
          >
            <label>
              Allowed site origins
              <textarea name="origins" rows={5} defaultValue={settings.origins.join('\n')}/>
            </label>
            <p>Enter one HTTPS origin per line, such as https://support.example.com. Include the port if the site uses a custom one.</p>
          </ActionDialog> : null}
        </> : null}
      </RequestState>
    </section>
  );
}
