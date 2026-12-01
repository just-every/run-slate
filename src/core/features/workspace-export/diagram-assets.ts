import { strToU8 } from 'fflate';
import type { BlockView } from '../../shared/api/content';
import type { DiagramContent } from '../editor/diagrams/content';
import { sanitizeDiagramPreview } from '../editor/diagrams/validation';

export type DiagramAssets = ReadonlyMap<string, { preview: string; source: string }>;

export function archiveDiagrams(pageId: string, blocks: BlockView[], entries: Record<string, Uint8Array>): DiagramAssets {
  const assets = new Map<string, { preview: string; source: string }>();
  for (const block of blocks) {
    if (block.blockType !== 'diagram') continue;
    const { preview, source } = block.content as unknown as DiagramContent;
    if (!preview || !source) continue;
    const path = `diagrams/${pageId}-${assets.size + 1}`;
    entries[`${path}.svg`] = strToU8(sanitizeDiagramPreview(preview));
    entries[`${path}.drawio`] = strToU8(source);
    assets.set(block.id, { preview: `../${path}.svg`, source: `../${path}.drawio` });
  }
  return assets;
}
