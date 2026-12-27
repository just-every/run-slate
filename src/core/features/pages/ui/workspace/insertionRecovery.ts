import { isRichTextEmpty, type EditorBlock } from "../../../editor/ui/types";

export type InsertionDraft = {
  blocks: EditorBlock[];
  expected?: Record<string, string>;
  /** Placement only. Unchanged neighbours contribute no text to the draft. */
  order?: string[];
};

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)]));
  return value;
}

export function sameBlock(a: EditorBlock, b: EditorBlock | undefined) {
  if (a === b) return true;
  if (!b || a.id !== b.id || a.type !== b.type || (a.indent ?? 0) !== (b.indent ?? 0)) return false;
  const {id: _a, type: _at, indent: _ai, synced: _as, copyRevisionId: _ar, ...left} = a;
  const {id: _b, type: _bt, indent: _bi, synced: _bs, copyRevisionId: _br, ...right} = b;
  return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
}

/** Neighbours in a structure request are not unsaved edits. Keeping them in
 * recovery would turn a later change to a different paragraph into a conflict. */
export function insertionEdits(blocks: EditorBlock[], baseline: EditorBlock[]) {
  const before = new Map(baseline.map(block => [block.id, block]));
  return blocks.filter(block => !sameBlock(block, before.get(block.id)));
}

/** A recovery copy is an uncertain insertion, never authority over saved blocks. */
export function recoverInsertion(draft: InsertionDraft, saved: EditorBlock[], revisions: Record<string, string>) {
  const blocks = [...saved], conflicts: EditorBlock[] = [];
  const { expected, order = draft.blocks.map(block => block.id) } = draft;
  const positions = new Map(order.map((id, position) => [id, position]));
  for (const block of draft.blocks) {
    const live = saved.find(item => item.id === block.id);
    if (live) {
      if (sameBlock(block, live)) continue;
      if (expected?.[block.id] && expected[block.id] === revisions[block.id]) {
        blocks[blocks.findIndex(item => item.id === block.id)] = { ...block, indent: live.indent };
        continue;
      }
      // Creation may have committed before its receipt was lost. An empty
      // recovered editable must never cover text saved into that durable ID.
      if ((block.type === "heading" || block.type === "paragraph") && isRichTextEmpty(block.text)) continue;
      conflicts.push(block);
    } else if (expected?.[block.id]) {
      // This was an existing block, since removed elsewhere. Do not resurrect it.
      conflicts.push(block);
    } else {
      // Keep a new step before the next surviving top-level step. Never move
      // or reparent a saved block, even when the shared page was rearranged.
      const position = positions.get(block.id);
      const next = position === undefined ? -1 : blocks.findIndex(item =>
        !item.indent && !item.layoutParentId && (positions.get(item.id) ?? -1) > position);
      blocks.splice(next < 0 ? blocks.length : next, 0, { ...block, indent: 0 });
    }
  }
  return { blocks, conflicts, pending: conflicts.length > 0 || blocks.length !== saved.length || blocks.some((block, index) => !sameBlock(block, saved[index])) };
}
