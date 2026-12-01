import { Buffer } from 'node:buffer';
import { ApiProblem } from '../../../app/problems';
import { html } from '../../publishing/html';
import { contentLimits } from '../../editor/limits';
import { pdfAssetRoot } from './assets';
import styles from './viewer.css?raw';

export async function pdfPreviewDocument(
  files: R2Bucket,
  file: { storage_key: string; original_name: string; content_type: string; size_bytes: number },
  origin: string,
) {
  if (file.content_type !== 'application/pdf') throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
  const name = html(file.original_name);
  const assets = html(pdfAssetRoot);
  const oversized = file.size_bytes > contentLimits.attachmentPreviewBytes;
  const object = oversized ? null : await files.get(file.storage_key);
  if (!oversized && !object) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
  // Base64 is inert in HTML. The opaque frame gets only the bytes the caller
  // was authorized to read, with no credentialed fetch or CORS on private data.
  const data = object ? Buffer.from(await object.arrayBuffer()).toString('base64') : '';
  const maximumMiB = contentLimits.attachmentPreviewBytes / (1024 * 1024);
  const contents = oversized
    ? `<p role="status">Preview unavailable. This PDF exceeds the ${maximumMiB} MiB preview limit.</p>`
    : `<div id="viewer" data-page-limit="${contentLimits.attachmentPreviewPages}">
    <div class="toolbar" hidden>
      <div class="controls" role="group" aria-label="Page navigation">
        <button type="button" id="previous-page" aria-label="Previous page">‹</button>
        <output id="page-number" aria-live="polite"></output>
        <button type="button" id="next-page" aria-label="Next page">›</button>
      </div>
      <div class="controls" role="group" aria-label="Zoom">
        <button type="button" id="zoom-out" aria-label="Zoom out">−</button>
        <output id="zoom-level">100%</output>
        <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
      </div>
      <div class="controls">
        <button type="button" id="fullscreen">Full screen</button>
        <a id="download" download="${name}">Download</a>
      </div>
      <form id="find" role="search" class="controls">
        <input id="query" aria-label="Find in PDF" placeholder="Find in PDF" type="search" maxlength="200" required>
        <button type="submit">Find</button>
        <button type="button" id="previous-match" aria-label="Previous match" disabled>‹</button>
        <button type="button" id="next-match" aria-label="Next match" disabled>›</button>
      </form>
    </div>
    <p id="status" role="status">Loading PDF preview…</p>
    <div id="viewport" tabindex="0" role="region" aria-label="PDF page">
      <div id="sheet"></div>
    </div>
  </div>
  <template id="pdf-data">${data}</template>
  <script type="module" src="${assets}viewer.mjs"></script>`;
  const assetSource = origin + pdfAssetRoot;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} · PDF preview</title>
  <link rel="stylesheet" href="${assets}pdf_viewer.css"><style>${styles}</style></head><body>${contents}</body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': `sandbox allow-scripts allow-downloads; default-src 'none'; script-src ${assetSource} 'wasm-unsafe-eval'; worker-src blob:; connect-src ${assetSource}; style-src 'unsafe-inline' ${assetSource}; font-src ${assetSource} blob: data:; img-src blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    },
  });
}
