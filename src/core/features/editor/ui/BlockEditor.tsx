import "./columns.css";
import { useRef, useState, type ReactNode } from "react";
import { DeniedState, ErrorState, LoadingState, cn, type SurfaceState } from "../../../ui";
import { knowledgeNoun } from "../../../shared/knowledge/vocabulary";
import { BlockRow } from "./BlockRow";
import { Editable } from "./blocks/Editable";
import { richTextToPlain } from "./types";
import type { BlockActions, BlockMove, BlockSaveState, ConflictChoice, EditorBlock } from "./types";

export interface BlockEditorProps {
  state?: SurfaceState;
  blocks: EditorBlock[];
  emptyBlockId?: string;
  canEdit: boolean;
  /** `SAVE-003` catches conflicts at block grain, so save state is per block. */
  saveState?: Record<string, BlockSaveState>;
  actions?: BlockActions;
  selectedBlockIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
  onChange: (blockId: string, next: EditorBlock, expectedRevision?: string) => void;
  /** Null inserts at the top of the body. */
  onInsert: (afterBlockId: string | null, anchor: HTMLElement) => void;
  onDelete: (blockId: string) => void;
  onMove: (blockId: string, move: BlockMove) => void;
  onDuplicate: (blockId: string) => void;
  onRetrySave?: (blockId: string) => void;
  onResolveConflict?: (blockId: string, choice: ConflictChoice) => void;
  /** The first characters typed into an empty body. */
  onStartWriting?: (text: string) => void;
  placeholder?: string;
  errorMessage?: string;
  onRetry?: () => void;
  onRequestAccess?: () => void;
  /** Slots under the last block: the page-level save state, an insert bar. */
  footer?: ReactNode;
  className?: string;
}

function Column({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="flex w-full justify-center gap-1">
      <div aria-hidden="true" className="block-gutter w-12 shrink-0" />
      <div className={cn("w-full max-w-reading min-w-0", className)}>{children}</div>
    </div>
  );
}

/**
 * The page body (`BLOCK-001`): an ordered list of blocks in a reading column,
 * each with a gutter handle and an insert button, selectable across neighbours,
 * and each carrying its own save state.
 */
export function BlockEditor({
  state = "ready",
  blocks,
  emptyBlockId,
  canEdit,
  saveState,
  actions,
  selectedBlockIds = [],
  onSelectionChange,
  onChange,
  onInsert,
  onDelete,
  onMove,
  onDuplicate,
  onRetrySave,
  onResolveConflict,
  onStartWriting,
  placeholder = "Write something, or press / for blocks",
  errorMessage,
  onRetry,
  onRequestAccess,
  footer,
  className,
}: BlockEditorProps) {
  const anchorId = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const select = (blockId: string, extend: boolean) => {
    if (!onSelectionChange) return;
    if (!extend || !anchorId.current) {
      anchorId.current = blockId;
      onSelectionChange([blockId]);
      return;
    }
    const from = blocks.findIndex((block) => block.id === anchorId.current);
    const to = blocks.findIndex((block) => block.id === blockId);
    if (from < 0 || to < 0) return;
    const [start, end] = from <= to ? [from, to] : [to, from];
    onSelectionChange(blocks.slice(start, end + 1).map((block) => block.id));
  };

  const dropOn = (sourceId: string | null, targetId: string) => {
    if (!sourceId || sourceId === targetId) return;
    const target=blocks.find(block=>block.id===targetId);
    if(target?.type==="column"){setDraggingId(null);onMove(sourceId,{kind:"into-column",columnId:targetId});return;}
    const from = blocks.findIndex((block) => block.id === sourceId);
    const to = blocks.findIndex((block) => block.id === targetId);
    setDraggingId(null);
    if (from < 0 || to < 0) return;
    onMove(sourceId, from < to ? { kind: "after", blockId: targetId } : { kind: "before", blockId: targetId });
  };

  const frame = (children: ReactNode) => (
    <div className={cn("mx-auto w-full max-w-wide px-3 py-4 sm:px-6", className)}>{children}</div>
  );

  if (state === "loading") {
    return frame(
      <Column>
        <LoadingState rows={6} />
      </Column>,
    );
  }

  if (state === "denied") {
    return frame(
      <Column>
        <DeniedState onRequestAccess={onRequestAccess} />
      </Column>,
    );
  }

  if (state === "error") {
    return frame(
      <Column>
        <ErrorState
          detail={errorMessage}
          onRetry={onRetry}
          title={`This ${knowledgeNoun("pageBody")} could not be loaded`}
        />
      </Column>,
    );
  }

  if (state === "empty" || blocks.length === 0) {
    return frame(
      <Column className="px-1">
        <Editable
          canEdit={canEdit}
          className="text-body leading-relaxed text-ink"
          label={knowledgeNoun("pageBody")}
          onChange={(text) => onStartWriting?.(richTextToPlain(text))}
          placeholder={placeholder}
          value={[]}
        />
      </Column>,
    );
  }

  const row = (block: EditorBlock) => (
        <BlockRow
          actions={actions}
          textLabel={block.id === emptyBlockId ? "Page body" : undefined}
          block={block}
          canEdit={canEdit}
          key={block.id}
          onChange={(next, expectedRevision) => onChange(block.id, next, expectedRevision)}
          onDelete={() => onDelete(block.id)}
          onDragEnd={() => setDraggingId(null)}
          onDragStart={() => setDraggingId(block.id)}
          onDropHere={() => dropOn(draggingId, block.id)}
          onTouchDrop={(targetId) => dropOn(block.id, targetId)}
          onDuplicate={() => onDuplicate(block.id)}
          onInsert={(anchor) => onInsert(block.id, anchor)}
          onMove={(move) => onMove(block.id, move)}
          onResolveConflict={(choice) => onResolveConflict?.(block.id, choice)}
          onRetrySave={() => onRetrySave?.(block.id)}
          onSelect={onSelectionChange ? ({ extend }) => select(block.id, extend) : undefined}
          placeholder={placeholder}
          saveState={saveState?.[block.id]}
          selected={selectedBlockIds.includes(block.id)}
        />
);
  function renderGroup(parentId: string | undefined): ReactNode {
    return blocks.filter(block=>block.layoutParentId === parentId).map(block=>block.type === "column" ? null : block.type === "columns" ? (
      <section key={block.id} aria-label="Columns section" data-block-id={block.id} className="columns-section">
        {row(block)}
        <div className="slate-columns" style={{"--column-count":block.count} as import("react").CSSProperties}>
          {blocks.filter(column=>column.layoutParentId===block.id && column.type==="column").map((column,index)=>(
            <div key={column.id} className="slate-column" data-column-id={column.id} data-block-id={column.id} role="group" aria-label={`Column ${index+1}`}
              onDragOver={canEdit?event=>event.preventDefault():undefined}
              onDrop={canEdit?event=>{event.preventDefault();event.stopPropagation();if(draggingId && blocks.find(item=>item.id===draggingId)?.type!=="columns")onMove(draggingId,{kind:"into-column",columnId:column.id});setDraggingId(null);}:undefined}>
              {renderGroup(column.id)}
              {canEdit?<button type="button" className="column-add" onClick={event=>onInsert(column.id,event.currentTarget)}>Add to column {index+1}</button>:null}
            </div>
          ))}
        </div>
      </section>
    ) : row(block));
  }

  return frame(
    <div className="flex flex-col">
      {renderGroup(undefined)}
      {footer ? <Column className="pt-3">{footer}</Column> : null}
    </div>,
  );
}
