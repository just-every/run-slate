import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';

const svgNamespace = 'http://www.w3.org/2000/svg';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const svgTags = new Set('svg g path rect circle ellipse line polyline polygon text tspan title desc defs linearGradient radialGradient stop clipPath mask use switch image a'.split(' '));
const svgAttributes = new Set('viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset fill-rule clip-rule opacity fill-opacity stroke-opacity transform id offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask font-family font-size font-style font-weight text-decoration text-anchor dominant-baseline dy dx preserveAspectRatio'.split(' '));
const fragment = /^#[\w:.-]+$/;
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/]+={0,2}$/i;

export function parseDrawingXml(input: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(input)) throw new Error('XML entities are forbidden.');
  return new DOMParser({ onError: (_level, message) => { throw new Error(message); } })
    .parseFromString(input, 'application/xml');
}

export function sanitizeDrawingSvg(input: string, allowMissingNamespace = false): string {
  const root = parseDrawingXml(input).documentElement;
  if (root?.localName !== 'svg' || (root.namespaceURI !== svgNamespace && !(allowMissingNamespace && !root.namespaceURI)))
    throw new Error('Expected an SVG document.');
  const inputNamespace = root.namespaceURI;

  // Keep sibling order and exact label whitespace, which affect appearance.
  function clean(element: Element, depth: number): void {
    if (depth > 80) throw new Error('The SVG is nested too deeply.');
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
      if (child.nodeType === 1 && 'localName' in child &&
          (child.namespaceURI === svgNamespace || child.namespaceURI === inputNamespace) &&
          svgTags.has(child.localName ?? '')) {
        clean(child as Element, depth + 1);
      } else if (child.nodeType !== 3) {
        element.removeChild(child);
      }
      child = next;
    }
  }
  clean(root, 0);
  if (!inputNamespace) root.setAttribute('xmlns', svgNamespace);
  return new XMLSerializer().serializeToString(root);
}
