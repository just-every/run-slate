import { useEffect, useState } from 'react';
import { renderEquation } from '../../source/equation';
import { equationSourceLimit, mermaidSourceLimit } from '../../source/limits';
import type { BlockRenderProps, SourceBlockData } from '../types';

function MermaidPreview({source}: {source: string}) {
  const [preview, setPreview] = useState<{source: string; svg?: string}>();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void import('../../source/mermaid').then(({renderDiagram}) => {
        if (current) setPreview({source, svg: renderDiagram(source)?.svg});
      }).catch(() => {
        if (current) setPreview({source});
      });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  }, [source]);
  if (preview?.source !== source) return <p role="status">Rendering diagram…</p>;
  return preview.svg
    ? <img className="mx-auto h-auto max-w-full" alt="Mermaid diagram" src={`data:image/svg+xml,${encodeURIComponent(preview.svg)}`}/>
    : <p role="status">Check the Mermaid syntax and diagram type.</p>;
}

export function SourceBlock({block, canEdit, onChange}: BlockRenderProps<SourceBlockData>) {
  const equation = block.type === 'equation';
  const label = equation ? 'LaTeX equation' : 'Mermaid diagram';
  const math = equation ? renderEquation(block.source, true) : undefined;
  return <div className="my-2 min-w-0 rounded-card border border-line">
    {canEdit && <label className="block p-2 text-small text-ink-muted">
      {label} source
      <textarea
        aria-label={`${label} source`}
        data-slate-block-input=""
        className="mt-1 block min-h-20 w-full resize-y rounded-control border border-line bg-sidebar p-2 font-mono text-small text-ink"
        maxLength={equation ? equationSourceLimit : mermaidSourceLimit}
        value={block.source}
        onChange={event => onChange({...block, source: event.target.value})}
      />
    </label>}
    {block.source.trim() && <div className="overflow-x-auto p-2" aria-label={label}>
      {equation
        ? math ? <div dangerouslySetInnerHTML={{__html: math}}/> : <p role="status">Check the LaTeX syntax.</p>
        : <MermaidPreview source={block.source}/>}
    </div>}
  </div>;
}
