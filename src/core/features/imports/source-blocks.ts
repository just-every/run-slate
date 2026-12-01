import { equationSourceLimit, mermaidSourceLimit } from '../editor/source/limits';

export function sourceBlockKind(language: string | undefined, source: string): 'equation' | 'mermaid' | undefined {
  const kind = language?.trim().toLowerCase();
  if ((kind === 'latex' || kind === 'tex') && source.length <= equationSourceLimit) return 'equation';
  if (kind === 'mermaid' && source.length <= mermaidSourceLimit) return 'mermaid';
}
