import type { EditorBlock } from "../features/editor/ui/types";
export type PendingEdit = {
  block: EditorBlock;
  key: string;
  revision: string;
  /** Keep an uncertain type-change request byte-for-byte for an explicit retry. */
  structure?: { revision: string; blocks: EditorBlock[]; blockRevisions: Record<string, string> };
};
export type DraftJournal = {
  version: 1;
  edits: [string, PendingEdit][];
  blocks: EditorBlock[];
};
export function readDraft(key: string): DraftJournal | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as DraftJournal;
    return value.version === 1 &&
      Array.isArray(value.edits) &&
      Array.isArray(value.blocks)
      ? value
      : null;
  } catch {
    return null;
  }
}
export function storeDraft(
  key: string,
  edits: Map<string, PendingEdit>,
  blocks: EditorBlock[],
) {
  if (!edits.size) {
    sessionStorage.removeItem(key);
    return;
  }
  const dirty = new Set(edits.keys());
  sessionStorage.setItem(
    key,
    JSON.stringify({
      version: 1,
      edits: [...edits],
      blocks: blocks.filter((block) => dirty.has(block.id)),
    } satisfies DraftJournal),
  );
}
export function discardDraft(key: string) {
  try { sessionStorage.removeItem(key); } catch { /* nothing to discard */ }
}

export type TitleDraft = { title: string; revision: string; key: string };

/** Older editors kept a single title per page across all tabs in this browser. */
export function readTitleDraft(key: string): TitleDraft | null {
  try {
    const raw = sessionStorage.getItem(key) ?? localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as TitleDraft;
    return typeof value.title === "string" && typeof value.revision === "string" && typeof value.key === "string"
      ? value : null;
  } catch {
    return null;
  }
}

/** A late receipt must not clear later typing or another tab's legacy draft. */
export function discardTitleDraft(key: string, draft: TitleDraft | undefined) {
  if (!draft) return;
  const previous = JSON.stringify(draft);
  try {
    if (sessionStorage.getItem(key) === previous) sessionStorage.removeItem(key);
    if (localStorage.getItem(key) === previous) localStorage.removeItem(key);
  } catch { /* Storage may be unavailable in this browser. */ }
}

export function storeTitleDraft(key: string, draft: TitleDraft, previous?: TitleDraft) {
  sessionStorage.setItem(key, JSON.stringify(draft));
  // Once this tab has adopted a legacy copy, retire only that exact value.
  try {
    if (previous && localStorage.getItem(key) === JSON.stringify(previous)) localStorage.removeItem(key);
  } catch { /* The tab copy is already stored. */ }
}

/** The browser-storage keys holding one member's unsent edits to one page. */
export function draftKeys(workspaceId: string, memberId: string, pageId: string) {
  return {
    journal: `slate:draft:${workspaceId}:${memberId}:${pageId}`,
    title: `slate:unsaved-title:${workspaceId}:${memberId}:${pageId}`,
  };
}
