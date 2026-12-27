import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "../../../../app/ui/WorkspaceContext";
import type { usePageEditor } from "../../../../client/usePageEditor";
import type { DocumentView } from "../../../../client/content";
import { errorMessage, TransportError } from "../../../../client/transport";
import { newBlock } from "../../../editor/ui/newBlock";
import type { EditorBlock } from "../../../editor/ui/types";
import { insertionEdits, recoverInsertion, sameBlock, type InsertionDraft } from "./insertionRecovery";

/** Keep the editable mounted while its creation and the latest typing commit. */
export function usePageInsertion(document: DocumentView, editor: ReturnType<typeof usePageEditor>) {
  const pageId = document.page.id;
  const { member } = useWorkspace();
  const key = `slate:insertion:${member.workspaceId}:${member.id}:${pageId}`;
  const legacyKey = `slate:first-block:${member.id}:${pageId}`;
  const [recovered] = useState<InsertionDraft | null>(() => {
    try {
      const stored = sessionStorage.getItem(key), legacy = sessionStorage.getItem(legacyKey);
      const parsed = stored ? JSON.parse(stored) : legacy ? [JSON.parse(legacy)] : null;
      const recovered = Array.isArray(parsed) ? {blocks: parsed as EditorBlock[]} : parsed as InsertionDraft | null;
      // A response can be interrupted after the server committed the creation.
      if (recovered && !recoverInsertion(recovered, editor.blocks, editor.blockRevisions()).pending) {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(legacyKey);
        return null;
      }
      return recovered;
    }
    catch { return null; }
  });
  const [draft, setDraft] = useState<EditorBlock[] | null>(recovered?.blocks ?? null);
  const [error, setError] = useState<string | undefined>(draft ? "Unsaved blocks were recovered in this tab. Review them before saving." : undefined);
  const [offline, setOffline] = useState(false);
  useEffect(() => setOffline(false), [document]);
  const current = useRef(draft), busy = useRef(false), alive = useRef(true);
  const recovering = useRef(Boolean(recovered));
  const latestEditor = useRef(editor); latestEditor.current = editor;
  const expected = useRef<Record<string, string> | undefined>(recovered?.expected);
  const order = useRef(recovered?.order ?? recovered?.blocks.map(block => block.id));
  const baseline = useRef(editor.readBlocks());
  function snapshot(blocks: EditorBlock[]): InsertionDraft {
    return { blocks: insertionEdits(blocks, baseline.current), expected: expected.current, order: order.current };
  }
  const [empty] = useState(() => newBlock("text", `first-${pageId}`));
  const recovery = recovering.current && draft
    ? recoverInsertion(snapshot(draft), editor.blocks, editor.blockRevisions())
    : null;
  useEffect(() => {
    if (!recovery || busy.current || recovery.conflicts.length) return;
    if (!recovery.pending) {
      remember(null);
      recovering.current = false;
      setError(undefined);
      return;
    }
    // Enter can interrupt a paragraph's own pending write. Its separate
    // Compare and Retry controls must use the text visible after the split.
    const changed = insertionEdits(recovery.blocks, editor.blocks).filter(block => editor.awaitingRetry(block.id));
    if (changed.length) {
      for (const block of changed) editor.change(block.id, block);
      if (editor.readBlocks() !== editor.blocks) rememberAgainstSaved(recovery.blocks);
    }
  }, [draft, editor.blocks, error]);
  useEffect(() => {
    alive.current = true;
    latestEditor.current.setFirstBlockDirty(Boolean(current.current));
    const prevent = (event: BeforeUnloadEvent) => {
      if (current.current) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", prevent);
    return () => { alive.current = false; window.removeEventListener("beforeunload", prevent); };
  }, [pageId]);
  function remember(blocks: EditorBlock[] | null) {
    current.current = blocks;
    latestEditor.current.setFirstBlockDirty(Boolean(blocks));
    if (alive.current) setDraft(blocks);
    try {
      if (blocks) sessionStorage.setItem(key, JSON.stringify(snapshot(blocks)));
      else { sessionStorage.removeItem(key); sessionStorage.removeItem(legacyKey); }
    } catch {
      setError("This browser could not keep a recovery copy. Keep this tab open until your blocks are saved.");
    }
  }
  function rememberAgainstSaved(blocks: EditorBlock[]) {
    baseline.current = latestEditor.current.readBlocks();
    expected.current = latestEditor.current.blockRevisions();
    remember(blocks);
  }
  async function save() {
    if (busy.current || !current.current) return;
    busy.current = true;
    setError(undefined);
    setOffline(false);
    try {
      // Enter may follow the last keystroke before its debounce or receipt.
      await latestEditor.current.flush();
      if (recovering.current) {
        const recovered = recoverInsertion(snapshot(current.current!), latestEditor.current.readBlocks(), latestEditor.current.blockRevisions());
        if (recovered.conflicts.length) throw new Error("Recovered blocks conflict with saved changes. Copy your recovered content or use the saved blocks.");
        if (!recovered.pending) { remember(null); recovering.current = false; return; }
        // Only adopted saved content receives fresh revisions. Conflicting
        // recovered content above can never be retried against a newer version.
        rememberAgainstSaved(recovered.blocks);
      }
      else {
        const saved = latestEditor.current.readBlocks();
        rememberAgainstSaved(current.current!.map(block => sameBlock(block, baseline.current.find(item => item.id === block.id)) ? saved.find(item => item.id === block.id) ?? block : block));
      }
      let sent: EditorBlock[];
      do {
        sent = current.current!;
        const committed = await latestEditor.current.structure(sent, expected.current);
        if (!alive.current) return;
        const saved = latestEditor.current.readBlocks();
        const versions = latestEditor.current.blockRevisions();
        expected.current = Object.fromEntries(committed.map(block => [block.id, block.revisionId]));
        // Keep typing made during the request, and adopt unchanged neighbours.
        remember(current.current!.map(block => {
          if (!sameBlock(block, sent.find(item => item.id === block.id))) return block;
          const fresh = saved.find(item => item.id === block.id);
          if (fresh) expected.current![block.id] = versions[block.id];
          return fresh ?? block;
        }));
        // More Enter presses can add blocks while creation is in transport.
      } while (current.current!.some((block, index) => block.id !== sent[index]?.id || block.type !== sent[index]?.type) || current.current!.length !== sent.length);
      for (const block of current.current!) {
        if (!sameBlock(block, sent.find(item => item.id === block.id)))
          latestEditor.current.change(block.id, block, expected.current?.[block.id]);
      }
      remember(null);
      recovering.current = false;
    } catch (cause) {
      recovering.current = true;
      if (alive.current) {
        setOffline(cause instanceof TransportError);
        setError(cause instanceof TransportError ? "Save unconfirmed. Keep this tab open until your inserted blocks are saved." : errorMessage(cause));
      }
    } finally { busy.current = false; }
  }
  function insert(blocks: EditorBlock[]) {
    if (recovery?.conflicts.length) return;
    order.current = blocks.map(block => block.id);
    if (!current.current || (recovery && !busy.current)) rememberAgainstSaved(blocks);
    else remember(blocks);
    if (!error) void save();
  }
  function change(id: string, block: EditorBlock) {
    if (recovery && !busy.current) {
      if (!recovery.conflicts.length) rememberAgainstSaved(recovery.blocks.map(item => item.id === id ? block : item));
    } else if (current.current) remember(current.current.map(item => item.id === id ? block : item));
    else if (!latestEditor.current.blocks.length) insert([block]);
    else latestEditor.current.change(id, block);
  }
  return {
    blocks: recovery ? (recovery.blocks.length ? recovery.blocks : [empty]) : draft ?? (editor.blocks.length ? editor.blocks : [empty]),
    pending: draft !== null,
    conflicts: recovery?.conflicts ?? [],
    offline,
    error,
    insert,
    change,
    retry: save,
    discard() {
      // Older full-page copies can contain both a conflict and an independent
      // new paragraph. Using the saved block must not discard the other notes.
      if (recovery && insertionEdits(recovery.blocks, editor.blocks).length) {
        rememberAgainstSaved(recovery.blocks);
        setError("The conflicting blocks now show the saved text. Review your remaining unsaved blocks.");
        return;
      }
      remember(null);
      recovering.current = false;
      setError(undefined);
    },
  };
}
