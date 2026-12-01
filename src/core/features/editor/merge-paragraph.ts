import { diffArrays } from "diff";
import type { InlineSpan, RichText } from "./ui/types";

type Token = { text: string; style: Omit<InlineSpan, "text">; styleKey: string; key: string; atomic: boolean };

function tokens(text: RichText): Token[] {
  return text.flatMap(({ text, ...style }) => {
    const { mention, status, equation, commentAnchorId, marks, colour, link } = style;
    const kind = mention?.kind ?? (status ? "status" : equation ? "equation" : undefined);
    const atomic = kind !== undefined;
    const styleKey = JSON.stringify([kind, mention?.id, status?.colour, commentAnchorId, marks, colour, link?.href]);
    return (atomic ? [text] : Array.from(text)).map(char => ({
      text: char,
      style,
      styleKey,
      atomic,
      // Page and group labels can differ between readers of the same mention.
      key: atomic ? JSON.stringify([kind, mention?.id ?? char]) : char,
    }));
  });
}

function changes(base: Token[], next: Token[]) {
  const kept = new Map<number, Token>();
  const inserted = new Map<number, Token[]>();
  let offset = 0, nextOffset = 0;
  for (const part of diffArrays(base, next, { comparator: (a, b) => a.key === b.key })) {
    if (part.added) {
      inserted.set(offset, part.value);
      nextOffset += part.count;
    }
    else if (part.removed) offset += part.count;
    else for (let i = 0; i < part.count; i++) kept.set(offset++, next[nextOffset++]!);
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
    if (previous && !previous.atomic && !token.atomic && previous.styleKey === token.styleKey)
      result[result.length - 1]!.text += token.text;
    else
      result.push({ text: token.text, ...token.style });
    previous = token;
  }
  for (let index = 0; index <= base.length; index++) {
    saved.inserted.get(index)?.forEach(append);
    edited.inserted.get(index)?.forEach(append);
    const savedToken = saved.kept.get(index), editedToken = edited.kept.get(index);
    if (savedToken && editedToken)
      append(editedToken.styleKey === base[index]!.styleKey ? savedToken : editedToken);
  }
  return result;
}
