import {layoutRoots} from '../editor/layout';
import {htmlBlock, htmlSource} from './html';
import type { BlockView } from '../../shared/api/content';
import { plainContent } from '../editor/validation';
import { headingAnchor, tocEntries, type TableOfContentsSettings } from '../editor/table-of-contents';
import { escapeMarkdown, markdownText } from './rich-text';

function fencedSource(language: string, source: string): string {
  const fence = '`'.repeat(Math.max(3, ...Array.from(source.matchAll(/`+/g), match => match[0].length + 1)));
  return `${fence}${language}\n${source}\n${fence}`;
}

export function markdownBlock(block: BlockView, blocks: BlockView[]): string {
  const c = block.content as Record<string, any>, text = markdownText(c.text);
  switch (block.blockType) {
    case 'columns': return `<!-- slate:columns -->\n${htmlBlock(block,blocks)}\n<!-- /slate:columns -->`;
    case 'column': return '';
    case 'table-of-contents': return `<!-- slate:table-of-contents ${JSON.stringify(c)} -->\n${tocEntries(blocks, c as TableOfContentsSettings).map(entry => `${'  '.repeat(entry.depth)}- [${escapeMarkdown(entry.text)}](${entry.href})`).join('\n')}\n<!-- /slate:table-of-contents -->`;
    case 'heading': return `<a id="${headingAnchor(block.id).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></a>\n${'#'.repeat(Number(c.level ?? 1))} ${text}`;
    case 'code': return fencedSource(c.language ?? '', c.code ?? '');
    case 'divider': return '---';
    case 'equation':
    case 'mermaid':
      return c.source.includes('\r') ? htmlSource(block.blockType, c.source)
        : `<!-- slate:source -->\n${fencedSource(block.blockType === 'equation' ? 'latex' : 'mermaid', c.source)}`;
    case 'quote': return `> ${text}`;
    case 'task': return `- [${c.done ? 'x' : ' '}] ${text}`;
    case 'list': return (c.items ?? []).map((item: any, index: number) => {
      const detail = c.variant === 'toggle' && item.detail?.length ? `\n\n${markdownText(item.detail)}\n` : '';
      return `${c.variant === 'numbered' ? `${index + 1}.` : '-'} ${markdownText(item.text)}${detail}`;
    }).join('\n');
    case 'media': return c.source?.fileId ? `[${escapeMarkdown(c.source.name ?? 'Attachment')}](../media/${c.source.fileId})` : plainContent(block.content);
    case 'file-card': return `[${escapeMarkdown(c.provider)} file](${c.url})`;
    case 'link-card': return `[${c.url ?? ''}](${c.url ?? ''})`;
    case 'expandable': return `${escapeMarkdown(c.summary ?? '')}\n\n${markdownText(c.content)}`;
    default: return text || plainContent(block.content);
  }
}

export const markdownDocument = (title: string, blocks: BlockView[]) => `# ${escapeMarkdown(title)}\n\n${layoutRoots(blocks).map(block => markdownBlock(block, blocks)).join('\n\n')}\n`;
