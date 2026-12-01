import { z } from 'zod';
import { ApiProblem } from '../../../app/problems';
import { parseDrawingXml, sanitizeDrawingSvg } from '../../../shared/sanitize-svg';
import { diagramLimit } from './content';

function checkSize(input: string) {
  if (new TextEncoder().encode(input).length > diagramLimit) throw new Error('The diagram is oversized.');
}

export function sanitizeDiagramPreview(input: string): string {
  checkSize(input);
  return sanitizeDrawingSvg(input);
}

export const diagramSchema = z.union([
  z.object({ source: z.null(), preview: z.null() }).strict(),
  z.object({ source: z.string().min(1).max(diagramLimit), preview: z.string().min(1).max(diagramLimit) }).strict(),
]).transform((content) => {
  if (content.source === null) return content;
  try {
    checkSize(content.source);
    const root = parseDrawingXml(content.source).documentElement;
    if (!root || root.namespaceURI || !['mxfile', 'mxGraphModel'].includes(root.localName ?? ''))
      throw new Error('Expected draw.io XML.');
    return { source: content.source, preview: sanitizeDiagramPreview(content.preview) };
  } catch {
    throw new ApiProblem(400, 'INVALID_DIAGRAM', 'Save a valid draw.io diagram and SVG preview within the diagram size limit.');
  }
});
