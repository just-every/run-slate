import { XMLValidator } from 'fast-xml-parser';
import seed from '../../../../seed.json';
import { listZipDirectory, validateZipLocalHeader, zipDirectoryInfo } from '../imports/archive';
import { inflateArchiveEntry } from '../imports/archive-stream';
import { orderedText, orderedXml, valueFor, type OrderedNode } from '../imports/docx-xml';
import { ImportError } from '../imports/errors';
import { importSafetyLimits } from '../imports/safety';

export type AttachmentTextStatus = 'indexed' | 'partial' | 'none';
export interface AttachmentSearchText { text: string; attachmentTextStatus: AttachmentTextStatus }
const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const searchableAttachmentTypes = new Set(['text/plain', 'text/markdown', 'text/csv', wordType]);
const wordBody = 'word/document.xml';
const maximumWordXmlBytes = 2 * 1024 * 1024;
const textBytes = seed.limits.attachmentTextBytes;
type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

/** Extract from the retained upload, with bounded reads and no external renderer. */
export async function attachmentSearchText(bucket: R2Bucket, file: {storageKey: string; contentType: string; sizeBytes: number}): Promise<AttachmentSearchText> {
  const {storageKey, contentType, sizeBytes} = file;
  const readWord = sizeBytes > 0 && contentType === wordType;
  const head = readWord ? await bucket.head(storageKey) : null;
  if (readWord && !head) throw new Error('The retained attachment is unavailable.');
  return extractText(contentType, head?.size ?? sizeBytes, async (offset, length) => {
    const object = await bucket.get(storageKey, {range: {offset, length}, ...(head ? {onlyIf: {etagMatches: head.etag}} : {})});
    if (!object || !('body' in object)) throw new Error('The retained attachment is unavailable or changed during indexing.');
    return new Uint8Array(await object.arrayBuffer());
  });
}

/** Restore already has the verified original bytes from the archive. */
export function attachmentSearchTextFromBytes(bytes: Uint8Array, contentType: string): Promise<AttachmentSearchText> {
  return extractText(contentType, bytes.length, async (offset, length) => bytes.subarray(offset, offset + length));
}

async function extractText(contentType: string, size: number, range: ReadRange): Promise<AttachmentSearchText> {
  const none = {text: '', attachmentTextStatus: 'none'} as const;
  if (!size) return none;
  try {
    const word = contentType === wordType;
    const partial = !word && size > textBytes;
    // A text range can end in the middle of a UTF-8 character.
    const value = word ? await wordText(size, range) : new TextDecoder().decode(await range(0, Math.min(size, textBytes)), {stream: partial});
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

async function wordText(size: number, readRange: ReadRange): Promise<string> {
  const range = async (offset: number, length: number) => {
    if (length < 0 || offset + length > size) throw new ImportError('IMPORT_ARCHIVE_INVALID', 'The Word archive is incomplete.');
    if (!length) return new Uint8Array();
    const bytes = await readRange(offset, length);
    if (bytes.length !== length) throw new ImportError('IMPORT_ARCHIVE_INVALID', 'The Word archive range is incomplete.');
    return bytes;
  };
  const tailBytes = Math.min(65557, size);
  const info = zipDirectoryInfo(await range(size - tailBytes, tailBytes));
  if (info.directorySize > maximumWordXmlBytes) return '';
  const directory = await range(info.directoryOffset, info.directorySize);
  const entry = listZipDirectory(directory, importSafetyLimits(), {info, archiveSize: size}).find(part => part.path === wordBody);
  if (!entry || Math.max(entry.compressedBytes, entry.expandedBytes) > maximumWordXmlBytes) return '';
  const header = await range(entry.localHeaderOffset, Math.min(131100, size - entry.localHeaderOffset));
  const start = validateZipLocalHeader(header, entry, 0, size);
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
