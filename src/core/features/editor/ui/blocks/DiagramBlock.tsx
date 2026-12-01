import { useState } from 'react';
import { Button } from '../../../../ui';
import { diagramPreviewUrl } from '../../diagrams/content';
import type { DiagramBlockData } from '../types';
import { DiagramEditor } from './DiagramEditor';

export function DiagramBlock({ block, canEdit, onChange, blockRevision }: {
  block: DiagramBlockData;
  canEdit: boolean;
  onChange: (block: DiagramBlockData, expectedRevision?: string) => void;
  blockRevision?: (blockId: string) => string | undefined;
}) {
  const [editing, setEditing] = useState<{ source: string | null; revision: string }>();
  const revision = blockRevision?.(block.id);
  const download = () => {
    if (!block.source) return;
    const url = URL.createObjectURL(new Blob([block.source], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'diagram.drawio';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <figure className="my-3">
    {block.preview && <img src={diagramPreviewUrl(block.preview)} alt="Diagram" className="max-w-full rounded bg-white" />}
    {!block.preview && !canEdit && <p className="text-ink-muted">Empty diagram</p>}
    <div className="mt-2 flex flex-wrap gap-2">
      {canEdit && <Button size="sm" variant="secondary" disabled={!revision} onClick={() => {
        if (revision) setEditing({ source: block.source, revision });
      }}>{block.source ? 'Edit diagram' : 'Create diagram'}</Button>}
      {block.source && <Button size="sm" variant="secondary" onClick={download}>Download .drawio</Button>}
    </div>
    {editing && canEdit && <DiagramEditor
      source={editing.source}
      onClose={() => setEditing(undefined)}
      onSave={diagram => { onChange({ ...block, ...diagram }, editing.revision); setEditing(undefined); }}
    />}
  </figure>;
}
