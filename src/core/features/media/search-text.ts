import { XMLValidator } from 'fast-xml-parser';
import seed from '../../../../seed.json';
import { listZipDirectory, validateZipLocalHeader, zipDirectoryInfo } from '../imports/archive';
import { inflateArchiveEntry } from '../imports/archive-stream';
import { orderedText, orderedXml, valueFor, type OrderedNode } from '../imports/docx-xml';
import { ImportError } from '../imports/errors';
import { importSafetyLimits } from '../imports/safety';

export type AttachmentTextStatus = 'indexed' | 'partial' | 'none';
const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const wordBody = 'word/document.xml';
const maximumWordXmlBytes = 2 * 1024 * 1024;
const textBytes = seed.limits.attachmentTextBytes;

/** Extract from the retained upload, with bounded reads and no external renderer. */
export async function attachmentSearchText(bucket: R2Bucket, file: {storageKey: string; contentType: string; sizeBytes: number}): Promise<{text: string; attachmentTextStatus: AttachmentTextStatus}> {
  const none = {text: '', attachmentTextStatus: 'none'} as const;
  if (!file.sizeBytes) return none;
  try {
    let value: string;
    let partial = false;
    if (file.contentType === wordType) {
      value = await wordText(bucket, file.storageKey);
    } else {
      const object = await bucket.get(file.storageKey, {range: {offset: 0, length: Math.min(file.sizeBytes, textBytes)}});
      if (!object) throw new Error('The retained attachment is unavailable.');
      partial = file.sizeBytes > textBytes;
      const bytes = await object.arrayBuffer();
      // A range can end in the middle of a UTF-8 character.
      value = new TextDecoder().decode(bytes, {stream: partial});
    }
    const normalized = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
    const bytes = new Uint8Array(textBytes);
    const {read, written} = new TextEncoder().encodeInto(normalized, bytes);
    const text = new TextDecoder().decode(bytes.subarray(0, written));
    return {text, attachmentTextStatus: partial || read < normalized.length ? 'partial' : text ? 'indexed' : 'none'};
  } catch (error) {
    if (error instanceof ImportError) return none;
    throw error;
  }
}

async function wordText(bucket: R2Bucket, key: string): Promise<string> {
  const object = await bucket.head(key);
  if (!object) throw new Error('The retained attachment is unavailable.');
  const range = async (offset: number, length: number) => {
    if (length < 0 || offset + length > object.size) throw new ImportError('IMPORT_ARCHIVE_INVALID', 'The Word archive is incomplete.');
    if (!length) return new Uint8Array();
    const part = await bucket.get(key, {range: {offset, length}, onlyIf: {etagMatches: object.etag}});
    if (!part || !('body' in part)) throw new Error('The retained Word attachment changed during indexing.');
    const bytes = new Uint8Array(await part.arrayBuffer());
    if (bytes.length !== length) throw new ImportError('IMPORT_ARCHIVE_INVALID', 'The Word archive range is incomplete.');
    return bytes;
  };
  const tailBytes = Math.min(65557, object.size);
  const info = zipDirectoryInfo(await range(object.size - tailBytes, tailBytes));
  if (info.directorySize > maximumWordXmlBytes) return '';
  const directory = await range(info.directoryOffset, info.directorySize);
  const entry = listZipDirectory(directory, importSafetyLimits(), {info, archiveSize: object.size}).find(part => part.path === wordBody);
  if (!entry || Math.max(entry.compressedBytes, entry.expandedBytes) > maximumWordXmlBytes) return '';
  const header = await range(entry.localHeaderOffset, Math.min(131100, object.size - entry.localHeaderOffset));
  const start = validateZipLocalHeader(header, entry, 0, object.size);
  const compressed = await range(start, entry.compressedBytes);
  const body = inflateArchiveEntry(compressed, entry.method, entry.expandedBytes);
  const xml = await new Response(body).text();
  if (/<!\s*(?:doctype|entity)\b/i.test(xml) || XMLValidator.validate(xml) !== true) return '';
  const document = orderedXml(xml, wordBody).find(node => 'document' in node);
  const paragraphs: string[] = [];
  const collect = (nodes: unknown[]) => {
    for (const node of nodes as OrderedNode[]) {
      if ('p' in node) paragraphs.push(orderedText(valueFor(node, 'p')));
      else for (const child of Object.values(node)) if (Array.isArray(child)) collect(child);
    }
  };
  if (document) collect(valueFor(document, 'document').flatMap(node => valueFor(node as OrderedNode, 'body')));
  return paragraphs.join('\n');
}
