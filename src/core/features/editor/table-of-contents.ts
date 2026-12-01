import type { SyncedContent, SyncedResolution } from '../../shared/api/content';

export interface TableOfContentsSettings {
  minLevel: number;
  maxLevel: number;
  style: 'flat' | 'nested';
}
export interface TocEntry { id: string; level: 1 | 2 | 3; text: string; depth: number; href: string }
export const headingAnchor = (id: string) => `block-${id}`;

interface HeadingSpan { text: string; mention?: { label?: string } }
interface DisplayedBlock {
  id: string;
  blockType: string;
  content: unknown;
  synced?: SyncedResolution;
}

function displayedHeading(block: DisplayedBlock) {
  if (block.blockType === 'heading') return block.content as { level: 1 | 2 | 3; text: HeadingSpan[] };
  const content = block.blockType === 'synced-source'
    ? block.content as SyncedContent<HeadingSpan>
    : block.blockType === 'synced-reference' && block.synced?.state === 'ready'
      ? block.synced as unknown as SyncedContent<HeadingSpan>
      : undefined;
  if (content?.format?.type === 'heading') return { level: content.format.level, text: content.text };
}

/** Derive links from the displayed revision; never save a second copy of headings. */
export function tocEntries(blocks: readonly DisplayedBlock[], settings: TableOfContentsSettings): TocEntry[] {
  const levels: number[] = [], entries: TocEntry[] = [];
  for (const block of blocks) {
    const content = displayedHeading(block);
    if (!content || content.level < settings.minLevel || content.level > settings.maxLevel) continue;
    const text = content.text.map(span => span.mention?.label ?? span.text).join('').trim();
    if (!text) continue;
    while (levels.length && levels.at(-1)! >= content.level) levels.pop();
    entries.push({id:block.id,level:content.level,text,depth:settings.style === 'flat' ? 0 : levels.length,href:`#${encodeURIComponent(headingAnchor(block.id))}`});
    levels.push(content.level);
  }
  return entries;
}
