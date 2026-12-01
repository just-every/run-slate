import { useRef, useState } from 'react';
import { ActionDialog } from '../../../../app/ui/ActionDialog';
import { RequestState } from '../../../../app/ui/RequestState';
import { useWorkspace } from '../../../../app/ui/WorkspaceContext';
import type { ContentReceipt } from '../../../../client/content';
import { mutate, operationKey } from '../../../../client/transport';
import { useResource } from '../../../../client/useResource';
import { CardLengthWarning } from '../../../pages/ui/workspace/CardLengthWarning';

interface CardLink { id: string; title: string }

export function ContainerCards({ containerId, cards, canCreate }: { containerId: string; cards: CardLink[]; canCreate: boolean }) {
  const [creating, setCreating] = useState(false);
  return <section aria-label="Card collection">
    <div className="action-row">
      {canCreate ? <button className="primary-button" onClick={() => setCreating(true)}>Create card</button> : null}
    </div>
    {cards.length ? (
      <ul className="row-list">{cards.map(card => <li key={card.id}><a href={`/app/pages/${encodeURIComponent(card.id)}`}>{card.title}</a></li>)}</ul>
    ) : <p className="muted">No cards yet</p>}
    {creating ? <CreateCard containerId={containerId} onClose={() => setCreating(false)} /> : null}
  </section>;
}

function CreateCard({ containerId, onClose }: { containerId: string; onClose: () => void }) {
  const { member } = useWorkspace();
  const members = useResource<{ items: { id: string; displayName: string }[] }>('/api/members');
  const [body, setBody] = useState('');
  const attempt = useRef<{ payload: string; key: string; blockIds: string[] } | undefined>(undefined);
  return <ActionDialog title="Create a card" action="Save card" onClose={onClose} submitDisabled={!members.data?.items.length} onSubmit={async form => {
    const title = String(form.get('title')).trim();
    const ownerMemberId = String(form.get('owner'));
    const lines = body ? body.split('\n') : [];
    const payload = JSON.stringify([title, ownerMemberId, body]);
    if (attempt.current?.payload !== payload) {
      attempt.current = { payload, key: operationKey(), blockIds: lines.map(() => crypto.randomUUID()) };
    }
    const { key, blockIds } = attempt.current;
    const { value } = await mutate<ContentReceipt>('/api/pages', {
      operationKey: key, containerId, title, pageKind: 'card', properties: { ownerMemberId },
      blocks: lines.map((text, index) => ({
        id: blockIds[index], blockType: 'paragraph', treePosition: String(index).padStart(8, '0'), content: { text: [{ text }] },
      })),
    });
    window.location.assign(`/app/pages/${encodeURIComponent(value.pageId)}`);
    return false;
  }}>
    <label>Question title<input name="title" placeholder="How do we…?" required maxLength={1000} /></label>
    <RequestState loading={members.loading} error={members.error} retry={members.reload}>
      {members.data ? <label>Owner<select name="owner" defaultValue={member.id} required>
        {members.data.items.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}
      </select></label> : null}
    </RequestState>
    <label>Answer<textarea rows={8} value={body} onChange={event => setBody(event.target.value)} /></label>
    <CardLengthWarning text={body} />
    <p>Verification required</p>
  </ActionDialog>;
}
