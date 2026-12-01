import type { FeatureContext } from '../../app/feature-context';
import type { BlockView } from '../../shared/api/content';
import { ApiProblem } from '../../app/problems';
import { serveMedia } from '../media/service';
import type { DiagramContent } from '../editor/diagrams/content';
import { sanitizeDiagramPreview } from '../editor/diagrams/validation';
import { xml } from './docx-xml';
export interface WordImage { path:string;type:string;extension:string;bytes:Uint8Array;relationship:string;id:number }
const imageTypes:Record<string,string>={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/svg+xml':'svg'};
export async function wordImages(ctx:FeatureContext,blocks:BlockView[]):Promise<Map<string,WordImage>> {
  const images=new Map<string,WordImage>();
  for(const block of blocks) {
    if (block.blockType === 'diagram') {
      const { preview } = block.content as unknown as DiagramContent;
      if (!preview) continue;
      const id = images.size + 1;
      images.set(`diagram:${block.id}`, { path: `media/image${id}.svg`, type: 'image/svg+xml', extension: 'svg',
        bytes: new TextEncoder().encode(sanitizeDiagramPreview(preview)), relationship: `image${id}`, id });
      continue;
    }
    const content=block.content as {kind?:string;source?:{fileId?:string;url?:string}|null};
    const fileId=content.source?.fileId ?? /^\/api\/media\/([^/?#]+)/.exec(content.source?.url ?? '')?.[1];
    if(block.blockType!=='media'||content.kind!=='image'||!fileId||images.has(fileId))continue;
    let response:Response;
    try { response=await serveMedia(ctx,fileId); }
    catch(error) { if(error instanceof ApiProblem&&error.status===404)continue; throw error; }
    const type=response.headers.get('Content-Type')!,extension=imageTypes[type];
    if(!extension)throw new ApiProblem(400,'EXPORT_IMAGE_TYPE','This image format cannot be written to Word.');
    const id=images.size+1;
    images.set(fileId,{path:`media/image${id}.${extension}`,type,extension,bytes:new Uint8Array(await response.arrayBuffer()),relationship:`image${id}`,id});
  }
  return images;
}
export function wordDrawing(block:BlockView,images:ReadonlyMap<string,WordImage>,drawingId:number):string|undefined {
  const content=block.content as {alt?:string;source?:{fileId?:string;url?:string;name?:string}|null};
  const fileId=content.source?.fileId ?? /^\/api\/media\/([^/?#]+)/.exec(content.source?.url ?? '')?.[1];
  const diagram = block.blockType === 'diagram';
  const image = diagram ? images.get(`diagram:${block.id}`) : fileId ? images.get(fileId) : undefined;
  if(!image)return undefined;
  // Use the natural aspect ratio where available and fit on the page.
  const view=new DataView(image.bytes.buffer,image.bytes.byteOffset,image.bytes.byteLength);
  const svg = image.extension === 'svg';
  const svgViewBox = svg ? /\bviewBox="([^"]+)"/.exec(new TextDecoder().decode(image.bytes))?.[1]?.trim().split(/[\s,]+/).map(Number) : undefined;
  const svgDimensions = svgViewBox?.length === 4 && Number.isFinite(svgViewBox[2]) && Number.isFinite(svgViewBox[3]) && svgViewBox[2]! > 0 && svgViewBox[3]! > 0 ? svgViewBox.slice(2) : undefined;
  const dimensions=svgDimensions ?? (image.extension==='png'&&view.byteLength>=24?[view.getUint32(16),view.getUint32(20)]:image.extension==='gif'&&view.byteLength>=10?[view.getUint16(6,true),view.getUint16(8,true)]:[640,480]);
  const ratio = Math.max(1, dimensions[1]!) / Math.max(1, dimensions[0]!);
  const maxWidth = 5486400, maxHeight = 7886700;
  const width = Math.max(1, Math.round(Math.min(maxWidth, maxHeight / ratio)));
  const height = Math.max(1, Math.round(Math.min(maxHeight, maxWidth * ratio)));
  const name = xml(diagram ? 'Diagram' : content.source?.name);
  const description = xml(diagram ? 'Diagram' : content.alt);
  const svgExtension = svg ? `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip r:embed="${image.relationship}"/></a:ext></a:extLst>` : '';
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${drawingId}" name="${name}" descr="${description}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${drawingId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${image.relationship}">${svgExtension}</a:blip><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}
