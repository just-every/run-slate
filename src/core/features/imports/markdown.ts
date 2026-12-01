import {htmlBlocks} from './html';
import {createImportReport, reportUnmapped} from './report';
import type { ImportedBlock, ImportedEquation, ImportedLink, ImportedStatus, ImportReport } from "./types";
import { safeImportLink } from "./url";
import { parseTableOfContentsSettings } from "./portable-blocks";
import { parseMarkupFragment, textOf } from "./markup";
import { inlineEquationSource } from "../editor/source/limits";
import { sourceBlockKind } from "./source-blocks";

const marker = /^\s*(#{1,6})\s+(.+)$/;
const bullet = /^\s*[-*+]\s+(.+)$/;
const ordered = /^\s*\d+[.)]\s+(.+)$/;
const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const fencedCode = /^(`{3,})([^`]*)$/;
const sourceMarker = '<!-- slate:source -->';
const portableSource = /^<pre><code data-slate-source="(?:equation|mermaid)">[^<]*<\/code><\/pre>$/;

const inlineTokens = new RegExp([
  /\\./,
  /(?<codeFence>`+)(?=[^`]).*?\k<codeFence>(?!`)/,
  /(?<equation>\$(?![$\s])(?:\\.|[^$\\\r\n])+(?<!\s)\$)/,
  /(?<portable><span data-slate-equation>[^<]*<\/span>)/,
  /!?\[(?<label>(?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\]\{status:(?:grey|blue|green|yellow|red|purple)\})*)\](?:\{status:(?<colour>grey|blue|green|yellow|red|purple)\}|\((?<target>[^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\))/,
].map(pattern => pattern.source).join('|'), 'g');

function inlineMarkdown(source: string): { text: string; links: ImportedLink[]; statuses: ImportedStatus[]; equations: ImportedEquation[] } {
  const links: ImportedLink[] = [], statuses: ImportedStatus[] = [], equations: ImportedEquation[] = [];
  let text = "", cursor = 0;
  for (const match of source.matchAll(inlineTokens)) {
    const {equation, portable, label: rawLabel, colour, target} = match.groups!;
    const math = equation?.slice(1, -1) ?? (portable ? textOf(parseMarkupFragment(portable)) : undefined);
    if (math !== undefined) {
      if (!inlineEquationSource(math)) continue;
      text += stripFormatting(source.slice(cursor, match.index));
      const textStart = text.length;
      text += math;
      equations.push({source: math, textStart, textEnd: text.length});
      cursor = match.index! + match[0].length;
      continue;
    }
    if (rawLabel === undefined) continue;
    text += stripFormatting(source.slice(cursor, match.index));
    const label = colour ? {text: stripFormatting(rawLabel), statuses: [], equations: []} : inlineMarkdown(rawLabel);
    const textStart = text.length;
    text += label.text;
    if (colour) statuses.push({textStart, textEnd: text.length, colour: colour as ImportedStatus["colour"]});
    else {
      statuses.push(...label.statuses.map(status => ({...status, textStart: status.textStart + textStart, textEnd: status.textEnd + textStart})));
      equations.push(...label.equations.map(item => ({...item, textStart: item.textStart + textStart, textEnd: item.textEnd + textStart})));
      const link = safeImportLink(target!);
      if (link) links.push({ ...link, ...(match[0].startsWith('!') ? {image: true as const} : {}), textStart, textEnd: text.length });
    }
    cursor = match.index! + match[0].length;
  }
  text += stripFormatting(source.slice(cursor));
  return { text, links, statuses, equations };
}

function block(sourceId: string, index: number, kind: ImportedBlock["kind"], text?: string): ImportedBlock {
  const inline = kind === "code" || kind === "equation" || kind === "mermaid"
    ? { text, links: [], statuses: [], equations: [] }
    : inlineMarkdown(text ?? "");
  return {
    sourceId: `${sourceId}#block-${index}`,
    sourceIdentityKind: "path-derived",
    kind,
    text: inline.text,
    links: inline.links,
    ...(inline.statuses.length ? {statuses: inline.statuses} : {}),
    ...(inline.equations.length ? {equations: inline.equations} : {}),
    children: [],
  };
}

function stripFormatting(value: string): string {
  return value.replace(/\\([\\[\]*_`~<>$])|([*_`~])/g, (_match, escaped: string | undefined) => escaped ?? "");
}

function tableRows(lines: string[]): string[][] {
  return lines.filter((line) => !/^\s*\|?\s*:?-{3,}/.test(line)).map((line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inlineMarkdown(cell.trim()).text));
}

export function markdownBlocks(markdown: string, sourceId: string, media?: { resolveMedia: (href: string) => string | undefined; report: ImportReport }): ImportedBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ImportedBlock[] = [];
  let index = 0;

  for (let cursor = 0; cursor < lines.length; cursor += 1) {
    const line = lines[cursor]!;
    if(line.trim()==='<!-- slate:columns -->'){
      const end=lines.indexOf('<!-- /slate:columns -->',cursor+1);
      if(end!==-1){blocks.push(...htmlBlocks(lines.slice(cursor+1,end).join('\n'),`${sourceId}#layout-${index++}`,media?.report??createImportReport(),media?.resolveMedia));cursor=end;continue;}
    }
    if (!line.trim()) continue;

    const toc = line.match(/^<!-- slate:table-of-contents (.+) -->$/);
    if (toc) {
      const settings = parseTableOfContentsSettings(toc[1]!);
      const end = lines.indexOf("<!-- /slate:table-of-contents -->", cursor + 1);
      if (settings && end >= 0) {
        const next = block(sourceId, index++, "table-of-contents");
        next.tableOfContents = settings;
        blocks.push(next);
        cursor = end;
        continue;
      }
    }
    if (/^<a id="block-[^"\n]*"><\/a>$/.test(line.trim())) continue;

    if (portableSource.test(line.trim())) {
      blocks.push(...htmlBlocks(line.trim(), `${sourceId}#source-${index++}`, createImportReport()));
      continue;
    }
    const marked = line.trim() === sourceMarker && fencedCode.test(lines[cursor + 1]?.trim() ?? '');
    if (marked) cursor++;
    const fence = fencedCode.exec(lines[cursor]!.trim());
    if (fence) {
      const language = fence[2]!.trim();
      const code: string[] = [];
      const closes = (line: string) => /^`+$/.test(line.trim()) && line.trim().length >= fence[1]!.length;
      cursor += 1;
      while (cursor < lines.length && !closes(lines[cursor]!)) code.push(lines[cursor++]!);
      const source = code.join("\n");
      const kind = (marked ? sourceBlockKind(language, source) : undefined) ?? "code";
      const next = block(sourceId, index++, kind, source);
      if (kind === "code") next.language = language || undefined;
      blocks.push(next);
      continue;
    }
    const heading = line.match(marker);
    if (heading) {
      const next = block(sourceId, index++, "heading", heading[2]!.trim());
      next.level = heading[1]!.length;
      blocks.push(next);
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(block(sourceId, index++, "divider"));
      continue;
    }
    const checked = line.match(task);
    if (checked) {
      const next = block(sourceId, index++, "task", checked[2]!.trim());
      next.checked = checked[1]!.toLowerCase() === "x";
      blocks.push(next);
      continue;
    }
    const list = line.match(bullet);
    if (list) {
      blocks.push(block(sourceId, index++, "bulleted-list", list[1]!.trim()));
      continue;
    }
    const numbered = line.match(ordered);
    if (numbered) {
      blocks.push(block(sourceId, index++, "numbered-list", numbered[1]!.trim()));
      continue;
    }
    if (/^>\s?/.test(line)) {
      blocks.push(block(sourceId, index++, "quote", line.replace(/^>\s?/, "").trim()));
      continue;
    }
    if (line.includes("|") && cursor + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[cursor + 1]!)) {
      const table = [line, lines[++cursor]!];
      while (cursor + 1 < lines.length && lines[cursor + 1]!.includes("|")) table.push(lines[++cursor]!);
      const next = block(sourceId, index++, "table");
      next.rows = tableRows(table);
      blocks.push(next);
      continue;
    }

    const paragraph = [line.trim()];
    while (cursor + 1 < lines.length && lines[cursor + 1]!.trim() && !marker.test(lines[cursor + 1]!) && !bullet.test(lines[cursor + 1]!) && !ordered.test(lines[cursor + 1]!) && !task.test(lines[cursor + 1]!) && !/^>\s?/.test(lines[cursor + 1]!) && !fencedCode.test(lines[cursor + 1]!.trim()) && lines[cursor + 1]!.trim() !== sourceMarker && !portableSource.test(lines[cursor + 1]!.trim()) && !/^\s*(---+|\*\*\*+|___+)\s*$/.test(lines[cursor + 1]!)) {
      paragraph.push(lines[++cursor]!.trim());
    }
    const rawParagraph = paragraph.join(" ");
    blocks.push(block(sourceId, index++, "paragraph", rawParagraph));
  }
  if (media) for (const imported of blocks) {
    const [link] = imported.links;
    const standalone = imported.kind === 'paragraph' && imported.links.length === 1 && link?.image && link.textStart === 0 && link.textEnd === imported.text?.length;
    const mediaSourceId = standalone ? media.resolveMedia(link.href) : undefined;
    if (mediaSourceId) {
      imported.kind = 'media';
      imported.mediaSourceId = mediaSourceId;
      imported.links = [];
    } else for (const image of imported.links.filter(link => link.image)) {
      reportUnmapped(media.report, 'Markdown image display', sourceId, `The image was imported as a link where possible: ${image.href}`);
    }
  }
  return blocks;
}
