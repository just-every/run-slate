import { Resvg } from '@cf-wasm/resvg';
import { renderDiagram } from '../editor/source/mermaid';
import noto from './assets/noto-sans-base64.txt?raw';

const fonts = {
  fontBuffers: [Uint8Array.from(atob(noto.trim()), char => char.charCodeAt(0))],
  loadSystemFonts: false,
  defaultFontFamily: 'Noto Sans',
};

export async function wordDiagram(source: string): Promise<Uint8Array | undefined> {
  const diagram = renderDiagram(source);
  if (!diagram) return;
  const {svg, width, height} = diagram;
  const zoom = Math.min(1.5, 1200 / width, 1400 / height);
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
