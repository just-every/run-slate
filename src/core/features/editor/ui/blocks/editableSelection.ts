import { isPlaceholderBreak } from "./readRichText";
import { diffChars } from "diff";
/** DOM text offsets survive React replacing a marked run's text node. */
export interface EditableSelection { anchor: number; focus: number }

/** Keep a local caret beside the same text when a peer's edit changes its offset. */
export function moveEditableSelection(selection: EditableSelection, before: string, after: string): EditableSelection {
  const changes = diffChars(before, after);
  function move(offset: number) {
    let next = 0;
    for (const { added, removed, value } of changes) {
      const length = value.length;
      if (added) next += length;
      else if (offset < length) return next + (removed ? 0 : offset);
      else {
        offset -= length;
        if (!removed) next += length;
      }
    }
    return next;
  }
  return { anchor: move(selection.anchor), focus: move(selection.focus) };
}
export function readEditableSelection(root: HTMLElement): EditableSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection?.anchorNode || !selection.focusNode || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const offset = (target: Node, position: number) => {
    let total = 0;
    let found = false;
    const visit = (node: Node) => {
      if (found) return;
      if (node.nodeType === Node.ELEMENT_NODE && node !== root) {
        const element = node as HTMLElement;
        const atomicLength = element.getAttribute("data-slate-atomic-length");
        if (atomicLength !== null) {
          // Mentions and status labels are immutable runs. Their decoration is
          // presentation, while slicing and formatting use its stored text.
          if (element.contains(target)) {
            total += position > 0 ? Number(atomicLength) : 0;
            found = true;
          } else total += Number(atomicLength);
          return;
        }
        if ((element.tagName === "DIV" || element.tagName === "P") && element.previousSibling) total++;
        if (element.tagName === "BR") { if (!isPlaceholderBreak(element, root)) total++; return; }
      }
      if (node === target) {
        if (node.nodeType === Node.TEXT_NODE) total += position;
        else Array.from(node.childNodes).slice(0, position).forEach(visit);
        found = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) total += node.textContent?.length ?? 0;
      else node.childNodes.forEach(visit);
    };
    visit(root);
    return total;
  };
  return { anchor: offset(selection.anchorNode, selection.anchorOffset), focus: offset(selection.focusNode, selection.focusOffset) };
}
/** Maps the editor's text offsets without changing the viewer's selection or focus. */
export function editablePoint(root: HTMLElement, offset: number): [Node, number] | undefined {
  let point: [Node, number] | undefined;
  const boundary = (node: Node, after: boolean): [Node, number] =>
    [node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode) + Number(after)];
  const visit = (node: Node) => {
    if (point) return;
    if (node.nodeType === Node.ELEMENT_NODE && node !== root) {
      const element = node as HTMLElement;
      const atomicLength = element.getAttribute("data-slate-atomic-length");
      if (atomicLength !== null) {
        const length = Number(atomicLength);
        // Never put a caret inside contenteditable=false: Chromium accepts
        // focus there but drops subsequent typing.
        if (offset <= length) point = boundary(node, offset > 0);
        else offset -= length;
        return;
      }
      if ((element.tagName === "DIV" || element.tagName === "P") && element.previousSibling) {
        if (offset === 0) { point = boundary(node, false); return; }
        offset--;
      }
      if (element.tagName === "BR") {
        const length = isPlaceholderBreak(element, root) ? 0 : 1;
        if (offset <= length) point = boundary(node, offset > 0);
        else offset -= length;
        return;
      }
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.textContent?.length ?? 0;
      if (offset <= length) point = [node, offset];
      else offset -= length;
    } else node.childNodes.forEach(visit);
  };
  visit(root);
  return point;
}

export function restoreEditableSelection(root: HTMLElement, value: EditableSelection): void {
  if (root.ownerDocument.activeElement !== root) return;
  const locate = (offset: number): [Node, number] => editablePoint(root, offset) ?? [root, root.childNodes.length];
  root.ownerDocument.getSelection()?.setBaseAndExtent(...locate(value.anchor), ...locate(value.focus));
}
