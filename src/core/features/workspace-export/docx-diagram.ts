import { Resvg } from '@cf-wasm/resvg';
import { renderDiagram } from '../editor/source/mermaid';
import noto from './assets/noto-sans-base64.txt?raw';

const fonts = {
  fontBuffers: [Uint8Array.from(atob(noto.trim()), char => char.charCodeAt(0))],
  loadSystemFonts: false,
  defaultFontFamily: 'Noto Sans',
};

export async function wordDiagram(source: string): Promise<Uint8Array | undefined> {
  const svg = renderDiagram(source);
  if (!svg) return;
  const [, width, height] = / width="([\d.]+)" height="([\d.]+)"/.exec(svg) ?? [];
  if (!width || !height) return;
  const zoom = Math.min(1.5, 1200 / Number(width), 1400 / Number(height));
  const rasterizer = await Resvg.async(svg, {font: fonts, fitTo: {mode: 'zoom', value: zoom}});
  try {
    const image = rasterizer.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    rasterizer.free();
  }
}
