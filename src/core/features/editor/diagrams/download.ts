import { ApiProblem } from '../../../app/problems';
import type { BlockView } from '../../../shared/api/content';
import type { DiagramContent } from './content';
import { sanitizeDiagramPreview } from './validation';

export function diagramFile(blocks: BlockView[], id: string, format: 'preview.svg' | 'source.drawio') {
  const block = blocks.find(block => block.id === id && block.blockType === 'diagram');
  const diagram = block?.content as DiagramContent | undefined;
  const preview = format === 'preview.svg';
  const body = preview ? diagram?.preview : diagram?.source;
  if (!body) throw new ApiProblem(404, 'NOT_FOUND', 'Diagram file not found.');
  return new Response(preview ? sanitizeDiagramPreview(body) : body, {
    headers: {
      'Content-Type': preview ? 'image/svg+xml; charset=utf-8' : 'application/octet-stream',
      'Content-Disposition': preview ? 'inline' : 'attachment; filename="diagram.drawio"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
