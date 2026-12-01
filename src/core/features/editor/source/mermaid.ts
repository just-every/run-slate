import { renderMermaidSVG } from 'beautiful-mermaid';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { html } from '../../publishing/html';
import { mermaidSourceLimit } from './limits';

const elements = new Set([
  'svg', 'g', 'defs', 'marker', 'rect', 'line', 'polyline', 'polygon',
  'path', 'circle', 'ellipse', 'text', 'tspan', 'title', 'desc',
]);
const geometry = new Set([
  'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'dx', 'dy',
  'rx', 'ry', 'r', 'cx', 'cy', 'd', 'points', 'transform', 'opacity',
  'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient',
  'fill-opacity', 'stroke-width', 'stroke-opacity', 'stroke-dasharray',
  'stroke-linecap', 'stroke-linejoin', 'font-size', 'font-weight',
  'font-style', 'text-anchor', 'dominant-baseline', 'alignment-baseline',
]);
const colours: Readonly<Record<string, string>> = {
  '--bg': '#ffffff', '--fg': '#27272a', '--_text': '#27272a',
  '--_text-sec': '#52525b', '--_text-muted': '#63636e', '--_text-faint': '#a1a1aa',
  '--_line': '#71717a', '--_arrow': '#3f3f46', '--_node-fill': '#f4f4f5',
  '--_node-stroke': '#a1a1aa', '--_group-fill': '#ffffff', '--_group-hdr': '#f4f4f5',
  '--_inner-stroke': '#d4d4d8', '--_key-badge': '#e4e4e7',
};
const chartColours = ['#2563eb', '#0f766e', '#a21caf', '#b45309'];

function chartAppearance(className: string): string {
  const classes = className.split(/\s+/);
  const series = /(?:^|\s)xychart-color-(\d+)(?=\s|$)/.exec(className)?.[1];
  const colour = chartColours[Number(series ?? 0) % chartColours.length];
  if (classes.includes('xychart-grid')) return ' fill="#d4d4d8" opacity="0.65"';
  if (classes.includes('xychart-bar')) return ` fill="${colour}" stroke="${colour}" stroke-width="1.5"`;
  if (classes.includes('xychart-line-shadow')) return ` fill="none" stroke="${colour}" stroke-width="5" opacity="0.12"`;
  if (classes.includes('xychart-line')) return ` fill="none" stroke="${colour}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"`;
  if (classes.includes('xychart-legend-line')) return ` stroke="${colour}"`;
  if (classes.includes('xychart-dot')) return ` fill="${colour}" stroke="#ffffff" stroke-width="2"`;
  return '';
}

function paint(value: string): string | undefined {
  const variable = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (variable) {
    const series = /^--xychart-(?:bar-fill|color)-(\d+)$/.exec(variable)?.[1];
    return series === undefined ? colours[variable] : chartColours[Number(series) % chartColours.length];
  }
  return /^(?:#[\da-f]{3,8}|[a-z]{1,24}|rgba?\([\d.,% ]+\))$/i.test(value) ? value : undefined;
}

function safeAttribute(name: string, value: string): string | undefined {
  if (name === 'fill' || name === 'stroke') return paint(value);
  if (name === 'id') return /^[\w-]+$/.test(value) ? value : undefined;
  if (name === 'marker-start' || name === 'marker-end') {
    return /^url\(#[\w-]+\)$/.test(value) ? value : undefined;
  }
  if (geometry.has(name) && /^[\w\s.,()+%-]+$/.test(value)) return value;
}

function svgText(value: string): string {
  return html(value.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, ''));
}

function serializeSvg(node: DefaultTreeAdapterTypes.ChildNode): string {
  if ('value' in node && node.nodeName === '#text') return svgText(node.value);
  if (!('tagName' in node) || node.namespaceURI !== 'http://www.w3.org/2000/svg' || !elements.has(node.tagName)) return '';
  const attributes = node.attrs.flatMap(({name, value, namespace}) => {
    const safe = namespace ? undefined : safeAttribute(name, value);
    return safe === undefined ? [] : [` ${name}="${html(safe)}"`];
  });
  const {tagName} = node;
  if (tagName === 'svg') attributes.push(' xmlns="http://www.w3.org/2000/svg"');
  if (tagName === 'text') attributes.push(' font-family="Noto Sans, sans-serif"');
  const classes = node.attrs.find(attr => attr.name === 'class')?.value;
  if (classes?.startsWith('xychart-')) attributes.push(chartAppearance(classes));
  const background = tagName === 'svg' ? '<rect width="100%" height="100%" fill="#ffffff"/>' : '';
  return `<${tagName}${attributes.join('')}>${background}${node.childNodes.map(serializeSvg).join('')}</${tagName}>`;
}

/** Only static SVG geometry and text cross this boundary. The renderer's CSS,
 * including its font imports, is discarded before browser or Word use. */
export function renderDiagram(source: string): {svg: string; width: number; height: number} | undefined {
  if (!source.trim() || source.length > mermaidSourceLimit) return;
  let generated: string;
  try {
    generated = renderMermaidSVG(source, {font: 'Noto Sans', transparent: true});
  } catch {
    return undefined;
  }
  const svg = parseFragment(generated).childNodes.find(node => 'tagName' in node && node.tagName === 'svg');
  if (!svg || !('attrs' in svg)) return;
  const width = Number(svg.attrs.find(attr => attr.name === 'width')?.value);
  const height = Number(svg.attrs.find(attr => attr.name === 'height')?.value);
  if (!(width > 0 && width <= 20_000 && height > 0 && height <= 20_000)) return;
  return {svg: serializeSvg(svg), width, height};
}
