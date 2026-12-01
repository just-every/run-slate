import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import { z } from 'zod';
import { ApiProblem } from '../../../app/problems';
import { diagramLimit } from './content';

const svgNamespace = 'http://www.w3.org/2000/svg';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const svgTags = new Set('svg g path rect circle ellipse line polyline polygon text tspan title desc defs linearGradient radialGradient stop clipPath mask use switch image a'.split(' '));
const svgAttributes = new Set('viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset fill-rule clip-rule opacity fill-opacity stroke-opacity transform id offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask font-family font-size font-style font-weight text-decoration text-anchor dominant-baseline dy dx preserveAspectRatio'.split(' '));
const fragment = /^#[\w:.-]+$/;
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/]+={0,2}$/i;

function parseXml(input: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(input) || new TextEncoder().encode(input).length > diagramLimit)
    throw new Error('Invalid or oversized diagram XML.');
  return new DOMParser({ onError: (_level, message) => { throw new Error(message); } })
    .parseFromString(input, 'application/xml');
}

export function sanitizeDiagramPreview(input: string): string {
  const document = parseXml(input);
  const root = document.documentElement;
  if (root?.localName !== 'svg' || root.namespaceURI !== svgNamespace) throw new Error('Expected a diagram SVG.');

  // Copy only SVG drawing primitives and local references. Preserve the
  // document order because it determines the stacking of diagram elements.
  const clean = (element: typeof root, depth: number): void => {
    if (depth > 80) throw new Error('The diagram preview is nested too deeply.');
    for (let index = element.attributes.length - 1; index >= 0; index--) {
      const attr = element.attributes.item(index)!;
      const value = attr.value;
      if ((attr.name === 'xmlns' && value === svgNamespace) ||
          (attr.name === 'xmlns:xlink' && value === xlinkNamespace)) continue;
      if (attr.localName === 'href' && (!attr.namespaceURI || attr.namespaceURI === xlinkNamespace) &&
          (element.localName === 'use' && fragment.test(value) || element.localName === 'image' && raster.test(value))) continue;
      if (!attr.namespaceURI && svgAttributes.has(attr.name) &&
          (!value.includes('\\') && !/url\s*\(/i.test(value) || /^url\(#[\w:.-]+\)$/.test(value))) continue;
      element.removeAttributeNode(attr);
    }
    for (let child = element.firstChild; child;) {
      const next = child.nextSibling;
      if (child.nodeType === 1 && 'localName' in child && child.namespaceURI === svgNamespace && svgTags.has(child.localName ?? '')) {
        clean(child as Element, depth + 1);
      } else if (child.nodeType !== 3) {
        element.removeChild(child);
      }
      child = next;
    }
  };
  clean(root, 0);
  return new XMLSerializer().serializeToString(root);
}

export const diagramSchema = z.union([
  z.object({ source: z.null(), preview: z.null() }).strict(),
  z.object({ source: z.string().min(1).max(diagramLimit), preview: z.string().min(1).max(diagramLimit) }).strict(),
]).transform((content) => {
  if (content.source === null) return content;
  try {
    const root = parseXml(content.source).documentElement;
    if (!root || root.namespaceURI || !['mxfile', 'mxGraphModel'].includes(root.localName ?? ''))
      throw new Error('Expected draw.io XML.');
    return { source: content.source, preview: sanitizeDiagramPreview(content.preview) };
  } catch {
    throw new ApiProblem(400, 'INVALID_DIAGRAM', 'Save a valid draw.io diagram and SVG preview within the diagram size limit.');
  }
});
