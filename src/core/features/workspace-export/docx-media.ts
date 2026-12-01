import type { FeatureContext } from '../../app/feature-context';
import type { BlockView } from '../../shared/api/content';
import { ApiProblem } from '../../app/problems';
import { serveMedia } from '../media/service';
import { xml } from './docx-xml';
export interface WordImage { path:string;type:string;extension:string;bytes:Uint8Array;relationship:string }
const imageTypes:Record<string,string>={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/svg+xml':'svg'};
const mediaKey = (fileId: string) => `file:${fileId}`;
const diagramKey = (blockId: string) => `mermaid:${blockId}`;
export async function wordImages(ctx:FeatureContext,blocks:BlockView[]):Promise<Map<string,WordImage>> {
  const images=new Map<string,WordImage>();
  const add = (key: string, type: string, extension: string, bytes: Uint8Array) => {
    const id = images.size + 1;
    images.set(key, {path: `media/image${id}.${extension}`, type, extension, bytes, relationship: `image${id}`});
  };
  for(const block of blocks) {
    if (block.blockType === 'mermaid') {
      const {source} = block.content as {source: string};
      if (source.trim()) {
        const {wordDiagram} = await import('./docx-diagram');
        const bytes = await wordDiagram(source);
        if (bytes) add(diagramKey(block.id), 'image/png', 'png', bytes);
      }
      continue;
    }
    if (block.blockType !== 'media') continue;
    const content=block.content as {kind?:string;source?:{fileId?:string;url?:string}|null};
    const fileId=content.source?.fileId ?? /^\/api\/media\/([^/?#]+)/.exec(content.source?.url ?? '')?.[1];
    if(content.kind!=='image'||!fileId)continue;
    const key = mediaKey(block.attachment?.url ?? fileId);
    if(images.has(key))continue;
    let response:Response;
    try { response=await serveMedia(ctx,fileId,undefined,block.attachment?.version); }
    catch(error) { if(error instanceof ApiProblem&&error.status===404)continue; throw error; }
    const type=response.headers.get('Content-Type')!,extension=imageTypes[type];
    if(!extension)throw new ApiProblem(400,'EXPORT_IMAGE_TYPE','This image format cannot be written to Word.');
    add(key, type, extension, new Uint8Array(await response.arrayBuffer()));
  }
  return images;
}
export function wordDrawing(block:BlockView,images:ReadonlyMap<string,WordImage>,drawingId:number):string|undefined {
  const content=block.content as {alt?:string;source?:{fileId?:string;url?:string;name?:string}|null};
  const diagram = block.blockType === 'mermaid';
  const fileId=content.source?.fileId ?? /^\/api\/media\/([^/?#]+)/.exec(content.source?.url ?? '')?.[1];
  const sourceKey = block.attachment?.url ?? fileId;
  const image = diagram ? images.get(diagramKey(block.id)) : sourceKey ? images.get(mediaKey(sourceKey)) : undefined;
  if(!image)return undefined;
  // Natural PNG/GIF aspect ratio; other formats use Word's standard picture box.
  const view=new DataView(image.bytes.buffer,image.bytes.byteOffset,image.bytes.byteLength);
  const dimensions=image.extension==='png'&&view.byteLength>=24?[view.getUint32(16),view.getUint32(20)]:image.extension==='gif'&&view.byteLength>=10?[view.getUint16(6,true),view.getUint16(8,true)]:[640,480];
  const ratio = Math.max(1, dimensions[1]!)/Math.max(1, dimensions[0]!);
  const width = diagram ? Math.round(Math.min(5486400, 7315200 / ratio, dimensions[0]! * 9525)) : 5486400;
  const height = Math.round(width * ratio);
  const name = xml(diagram ? 'Mermaid diagram' : block.attachment?.name ?? content.source?.name);
  const alt = xml(diagram ? 'Mermaid diagram' : content.alt);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${drawingId}" name="${name}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${drawingId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${image.relationship}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}
