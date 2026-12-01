import { diffArrays } from "diff";
import type { InlineSpan, RichText } from "./ui/types";

type Token = { text: string; style: Omit<InlineSpan, "text">; key: string; atomic: boolean };

function tokens(text: RichText): Token[] {
  return text.flatMap(({ text, ...style }) => {
    const { mention, status, commentAnchorId, marks, colour, link } = style;
    const atomic = !!(mention || status || commentAnchorId);
    return (atomic ? [text] : Array.from(text)).map(char => ({
      text: char,
      style,
      atomic,
      // Page and group labels can differ between readers of the same mention.
      key: JSON.stringify([
        mention?.id ? null : char,
        mention?.kind, mention?.id, status?.colour, commentAnchorId,
        marks, colour, link?.href,
      ]),
    }));
  });
}

function changes(base: Token[], next: Token[]) {
  const kept = new Set<number>();
  const inserted = new Map<number, Token[]>();
  let offset = 0;
  for (const part of diffArrays(base, next, { comparator: (a, b) => a.key === b.key })) {
    if (part.added) inserted.set(offset, part.value);
    else if (part.removed) offset += part.count;
    else for (const _ of part.value) kept.add(offset++);
  }
  return { kept, inserted };
}

/** Merge both changes against the same saved paragraph. Deletions affect only
 * original tokens, so they cannot erase insertions made by another editor. */
export function mergeParagraph(baseText: RichText, savedText: RichText, editedText: RichText): RichText {
  const base = tokens(baseText);
  const saved = changes(base, tokens(savedText));
  const edited = changes(base, tokens(editedText));
  const result: RichText = [];
  let previous: Token | undefined;
  function append(token: Token) {
    if (previous && !previous.atomic && !token.atomic && JSON.stringify(previous.style) === JSON.stringify(token.style))
      result[result.length - 1]!.text += token.text;
    else
      result.push({ text: token.text, ...token.style });
    previous = token;
  }
  for (let index = 0; index <= base.length; index++) {
    saved.inserted.get(index)?.forEach(append);
    edited.inserted.get(index)?.forEach(append);
    if (saved.kept.has(index) && edited.kept.has(index)) append(base[index]!);
  }
  return result;
}
