import type * as PDF from 'pdfjs-dist';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const viewer = element('viewer');
const viewport = element('viewport');
const sheet = element('sheet');
const status = element('status');
const toolbar = document.querySelector<HTMLElement>('.toolbar')!;
const pageNumber = element<HTMLOutputElement>('page-number');
const zoomLevel = element<HTMLOutputElement>('zoom-level');
const previousPage = element<HTMLButtonElement>('previous-page');
const nextPage = element<HTMLButtonElement>('next-page');
const zoomOut = element<HTMLButtonElement>('zoom-out');
const zoomIn = element<HTMLButtonElement>('zoom-in');
const fullscreen = element<HTMLButtonElement>('fullscreen');
const download = element<HTMLAnchorElement>('download');
const query = element<HTMLInputElement>('query');
const previousMatch = element<HTMLButtonElement>('previous-match');
const nextMatch = element<HTMLButtonElement>('next-match');

type TextContent = Awaited<ReturnType<PDF.PDFPageProxy['getTextContent']>>;
type TextItem = Extract<TextContent['items'][number], { str: string }>;
type Match = { page: number; from: number; to: number };
const zoomSteps = [.5, .75, 1, 1.25, 1.5, 2, 3];

function textItems(content: TextContent): TextItem[] {
  return content.items.filter((item): item is TextItem => 'str' in item);
}

function itemLength(item: TextItem) {
  return item.str.toLowerCase().length + Number(item.hasEOL);
}

async function start() {
  const libraryUrl = new URL('pdf.mjs', import.meta.url).href;
  const pdf: typeof PDF = await import(libraryUrl);
  const template = element<HTMLTemplateElement>('pdf-data');
  const binary = atob(template.content.textContent ?? '');
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index);
  template.remove();
  const file = new Blob([data], { type: 'application/pdf' });
  download.href = URL.createObjectURL(file);
  window.addEventListener('pagehide', event => {
    if (!event.persisted) URL.revokeObjectURL(download.href);
  });

  const workerModule = new URL('pdf.worker.mjs', import.meta.url).href;
  // The opaque frame can start a classic blob worker. Wait for the trusted
  // PDF.js worker module to install its message handler before sending bytes.
  const bootstrap = `import(${JSON.stringify(workerModule)}).then(
    () => self.postMessage('slate-pdf-ready'),
    () => self.postMessage('slate-pdf-failed'),
  );`;
  const workerUrl = URL.createObjectURL(new Blob([bootstrap], { type: 'text/javascript' }));
  const worker = new Worker(workerUrl);
  const workerFailure = new Promise<never>((_, reject) => {
    worker.addEventListener('error', () => reject(new Error('The PDF renderer could not be started.')), { once: true });
  });
  const workerReady = new Promise<void>((resolve, reject) => {
    function ready(event: MessageEvent) {
      if (event.data === 'slate-pdf-ready') resolve();
      else if (event.data === 'slate-pdf-failed') reject(new Error('The PDF renderer could not be loaded.'));
      else return;
      worker.removeEventListener('message', ready);
    }
    worker.addEventListener('message', ready);
  });
  try {
    await Promise.race([workerReady, workerFailure]);
  } catch (error) {
    worker.terminate();
    throw error;
  } finally {
    URL.revokeObjectURL(workerUrl);
  }
  pdf.GlobalWorkerOptions.workerPort = worker;
  const task = pdf.getDocument({
    data,
    cMapUrl: new URL('cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', import.meta.url).href,
    iccUrl: new URL('iccs/', import.meta.url).href,
    wasmUrl: new URL('wasm/', import.meta.url).href,
    enableXfa: false,
    stopAtErrors: true,
  });
  const loaded = await Promise.race([task.promise, workerFailure]).catch(error => {
    worker.terminate();
    if (error?.name !== 'PasswordException') throw error;
    status.textContent = 'Preview unavailable. This PDF is password-protected.';
    return null;
  });
  if (!loaded) return;
  const doc = loaded;
  const pageLimit = Number(viewer.dataset.pageLimit);
  if (doc.numPages > pageLimit) {
    status.textContent = `Preview unavailable. This PDF exceeds the ${pageLimit}-page preview limit.`;
    await task.destroy().finally(() => worker.terminate());
    return;
  }

  let page = 1;
  let zoom = 2;
  let renderId = 0;
  let searchId = 0;
  let activeSearch = '';
  let matches: Match[] = [];
  let matchIndex = -1;
  let rendering: PDF.RenderTask | undefined;
  let textLayer: PDF.TextLayer | undefined;
  const searchable = new Map<number, string>();

  async function render() {
    const id = ++renderId;
    rendering?.cancel();
    textLayer?.cancel();
    const requestedPage = page;
    const match = matches[matchIndex];
    const factor = zoomSteps[zoom]!;
    pageNumber.value = `Page ${requestedPage} of ${doc.numPages}`;
    previousPage.disabled = requestedPage === 1;
    nextPage.disabled = requestedPage === doc.numPages;
    zoomLevel.value = `${Math.round(factor * 100)}%`;
    zoomOut.disabled = zoom === 0;
    zoomIn.disabled = zoom === zoomSteps.length - 1;
    sheet.setAttribute('aria-busy', 'true');
    try {
      const current = await doc.getPage(requestedPage);
      if (id !== renderId) return;
      const natural = current.getViewport({ scale: 1 });
      const scale = Math.min(1, Math.max(1, viewport.clientWidth - 24) / natural.width) * factor;
      const view = current.getViewport({ scale });
      const pixelScale = Math.min(devicePixelRatio, 4096 / view.width, 4096 / view.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(view.width * pixelScale));
      canvas.height = Math.max(1, Math.floor(view.height * pixelScale));
      canvas.style.width = `${view.width}px`;
      canvas.style.height = `${view.height}px`;
      canvas.setAttribute('aria-hidden', 'true');
      // Render only the page and text. PDF annotations, actions, attachments,
      // forms and PDF.js scripting are never activated or projected into HTML.
      const renderTask = current.render({
        canvas, viewport: view, annotationMode: pdf.AnnotationMode.DISABLE,
        transform: [pixelScale, 0, 0, pixelScale, 0, 0],
      });
      rendering = renderTask;
      const [content] = await Promise.all([current.getTextContent(), renderTask.promise]);
      if (id !== renderId) return;
      const layer = document.createElement('div');
      layer.className = 'textLayer';
      sheet.style.width = `${view.width}px`;
      sheet.style.setProperty('--total-scale-factor', String(scale * current.userUnit));
      sheet.style.setProperty('--scale-round-x', '1px');
      sheet.style.setProperty('--scale-round-y', '1px');
      sheet.replaceChildren(canvas, layer);
      textLayer = new pdf.TextLayer({ textContentSource: content, container: layer, viewport: view });
      await textLayer.render();
      if (id !== renderId) return;
      if (match?.page === requestedPage) {
        let offset = 0;
        textItems(content).forEach((item, index) => {
          const end = offset + item.str.toLowerCase().length;
          if (offset < match.to && end > match.from) textLayer?.textDivs[index]?.setAttribute('data-match', '');
          offset += itemLength(item);
        });
        layer.querySelector('[data-match]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      sheet.setAttribute('aria-busy', 'false');
    } catch {
      if (id !== renderId) return;
      sheet.replaceChildren();
      sheet.setAttribute('aria-busy', 'false');
      status.textContent = 'Preview unavailable. This PDF page could not be rendered.';
    }
  }

  function goTo(number: number) {
    page = number;
    viewport.scrollTo(0, 0);
    void render();
  }

  function showMatch(index: number) {
    matchIndex = (index + matches.length) % matches.length;
    status.textContent = `Match ${matchIndex + 1} of ${matches.length}`;
    goTo(matches[matchIndex]!.page);
  }

  async function find() {
    const needle = query.value.trim().toLowerCase();
    if (!needle) return;
    if (activeSearch === needle && matches.length) {
      showMatch(matchIndex + 1);
      return;
    }
    const id = ++searchId;
    activeSearch = needle;
    matches = [];
    matchIndex = -1;
    previousMatch.disabled = nextMatch.disabled = true;
    status.textContent = 'Searching PDF…';
    const found: Match[] = [];
    try {
      for (let number = 1; number <= doc.numPages; number++) {
        let text = searchable.get(number);
        if (text === undefined) {
          const content = await (await doc.getPage(number)).getTextContent();
          text = textItems(content).map(item => item.str.toLowerCase() + (item.hasEOL ? ' ' : '')).join('');
          searchable.set(number, text);
        }
        if (id !== searchId) return;
        for (let offset = text.indexOf(needle); offset !== -1; offset = text.indexOf(needle, offset + needle.length)) {
          found.push({ page: number, from: offset, to: offset + needle.length });
        }
      }
      matches = found;
      previousMatch.disabled = nextMatch.disabled = found.length < 2;
      if (!found.length) {
        status.textContent = 'No matches';
        void render();
        return;
      }
      const fromPage = found.findIndex(match => match.page >= page);
      showMatch(Math.max(0, fromPage));
    } catch {
      if (id === searchId) status.textContent = 'This PDF could not be searched.';
    }
  }

  previousPage.onclick = () => goTo(page - 1);
  nextPage.onclick = () => goTo(page + 1);
  zoomOut.onclick = () => { zoom--; void render(); };
  zoomIn.onclick = () => { zoom++; void render(); };
  previousMatch.onclick = () => showMatch(matchIndex - 1);
  nextMatch.onclick = () => showMatch(matchIndex + 1);
  element<HTMLButtonElement>('find').onclick = () => { void find(); };
  query.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) void find();
  };
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.onclick = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : viewer.requestFullscreen();
    void change.catch(() => { status.textContent = 'Full screen is unavailable in this browser.'; });
  };
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
  });

  status.textContent = '';
  toolbar.hidden = false;
  new ResizeObserver(() => { void render(); }).observe(viewport);
}

void start().catch(() => {
  if (status.textContent === 'Loading PDF preview…') {
    status.textContent = 'Preview unavailable. This PDF is damaged or could not be loaded.';
  }
});
