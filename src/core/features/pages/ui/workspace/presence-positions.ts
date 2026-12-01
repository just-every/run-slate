import { editablePoint, readEditableSelection } from '../../../editor/ui/blocks/editableSelection';
import type { PresenceCursor, PresenceViewport } from '../../../collaboration/presence';

const fieldSelector = '[data-slate-editable]';
const blockSelector = '[data-block-id]';

function fields(block: HTMLElement) {
  return [...block.querySelectorAll<HTMLElement>(fieldSelector)].filter(field => field.closest(blockSelector) === block);
}

function caretRect(field: HTMLElement, offset: number) {
  const point = editablePoint(field, offset);
  if (!point) return null;
  const range = field.ownerDocument.createRange();
  range.setStart(...point);
  range.collapse(true);
  const bounds = range.getBoundingClientRect();
  return bounds.height ? bounds : null;
}

export function readPresenceCursor(body: HTMLElement | null): PresenceCursor | null {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !field.isContentEditable || !field.matches(fieldSelector) || !body?.contains(field)) return null;
  const block = field.closest<HTMLElement>(blockSelector);
  const selection = readEditableSelection(field);
  if (!block?.dataset.blockId || !selection) return null;

  const bounds = field.getBoundingClientRect();
  const caret = caretRect(field, selection.focus) ?? bounds;
  return {
    blockId: block.dataset.blockId,
    field: fields(block).indexOf(field),
    ...selection,
    x: Math.max(0, Math.round(caret.left - bounds.left)),
    y: Math.max(0, Math.round(caret.top - bounds.top)),
  };
}

function findBlock(body: HTMLElement, id: string) {
  return body.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);
}

export function renderPresenceCursor(body: HTMLElement, cursor: PresenceCursor) {
  const block = findBlock(body, cursor.blockId);
  const field = block && fields(block)[cursor.field];
  if (!field) return null;

  const bounds = field.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const root = body.getBoundingClientRect();
  const caret = caretRect(field, cursor.focus);
  const min = Math.min(cursor.anchor, cursor.focus), max = Math.max(cursor.anchor, cursor.focus);
  const start = editablePoint(field, min);
  const end = editablePoint(field, max);
  const range = field.ownerDocument.createRange();
  if (start && min !== max) {
    range.setStart(...start);
    range.setEnd(...(end ?? [field, field.childNodes.length] as const));
  }
  return {
    left: caret ? caret.left - root.left : bounds.left - root.left + Math.min(cursor.x, bounds.width),
    top: caret ? caret.top - root.top : bounds.top - root.top + Math.min(cursor.y, bounds.height),
    height: caret?.height ?? Math.min(bounds.height, parseFloat(getComputedStyle(field).lineHeight) || 20),
    selection: [...range.getClientRects()].filter(rect => rect.width && rect.height).map(rect => ({
      left: rect.left - root.left,
      top: rect.top - root.top,
      width: rect.width,
      height: rect.height,
    })),
  };
}

function viewportAnchor() {
  return window.innerHeight / 3;
}

export function readPresenceViewport(article: HTMLElement, body: HTMLElement | null): PresenceViewport {
  const at = viewportAnchor();
  const anchor = body && [...body.querySelectorAll<HTMLElement>(blockSelector)].find(block => {
    const box = block.getBoundingClientRect();
    return box.top <= at && box.bottom > at && !block.matches('.slate-column, .columns-section');
  });
  const bounds = (anchor ?? article).getBoundingClientRect();
  const offset = Math.min(1, Math.max(0, (at - bounds.top) / (bounds.height || 1)));
  return {blockId: anchor?.dataset.blockId ?? null, offset: Math.round(offset * 1000) / 1000};
}

export function followPresenceViewport(article: HTMLElement, body: HTMLElement | null, viewport: PresenceViewport) {
  const anchor = viewport.blockId ? body && findBlock(body, viewport.blockId) : article;
  const bounds = anchor?.getBoundingClientRect();
  if (bounds?.height) {
    const delta = bounds.top + viewport.offset * bounds.height - viewportAnchor();
    if (Math.abs(delta) > 1) window.scrollBy({top: delta, behavior: 'instant'});
  }
}
