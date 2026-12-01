export interface DiagramContent {
  source: string | null;
  preview: string | null;
}

export const diagramLimit = 192 * 1024;
export const diagramEditorPath = '/diagram-editor/';
export const diagramAssetHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD',
  'Access-Control-Allow-Headers': '*',
  'X-Content-Type-Options': 'nosniff',
};
export const blankDiagram = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';

export function diagramPreviewUrl(svg: string) {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
