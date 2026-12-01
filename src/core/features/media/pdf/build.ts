import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { transformWithOxc, type Plugin } from 'vite';
import { pdfAssetRoot } from './assets.ts';

const require = createRequire(import.meta.url);

export async function pdfPreviewAssets(): Promise<Plugin> {
  const distribution = dirname(require.resolve('pdfjs-dist/package.json'));
  const viewer = new URL('./viewer.ts', import.meta.url);
  const files = new Map([
    ['LICENSE.txt', 'LICENSE'],
    ['pdf.mjs', 'build/pdf.min.mjs'],
    ['pdf.worker.mjs', 'build/pdf.worker.min.mjs'],
    ['pdf_viewer.css', 'web/pdf_viewer.css'],
  ]);
  for (const directory of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
    for (const name of await readdir(join(distribution, directory))) {
      // The viewer never instantiates PDF.js's JavaScript scripting engine.
      if (name.startsWith('quickjs-eval')) continue;
      const path = directory + '/' + name;
      files.set(name.startsWith('LICENSE') ? path + '.txt' : path, path);
    }
  }
  const viewerSource = async () =>
    (await transformWithOxc(await readFile(viewer, 'utf8'), viewer.pathname, { lang: 'ts' })).code;
  return {
    name: 'slate-pdf-preview-assets',
    configureServer(server) {
      server.middlewares.use(pdfAssetRoot.slice(0, -1), async (req, res, next) => {
        const name = req.url?.split('?')[0]?.slice(1);
        const path = name && files.get(name);
        if (name !== 'viewer.mjs' && !path) return next();
        try {
          const type = name?.endsWith('.mjs') || name?.endsWith('.js') ? 'text/javascript'
            : name?.endsWith('.css') ? 'text/css'
            : name?.endsWith('.wasm') ? 'application/wasm'
            : name?.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream';
          res.setHeader('Content-Type', type);
          res.end(path ? await readFile(join(distribution, path)) : await viewerSource());
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      if (this.environment.name !== 'client') return;
      const emit = (name: string, source: string | Uint8Array) =>
        this.emitFile({ type: 'asset', fileName: pdfAssetRoot.slice(1) + name, source });
      emit('viewer.mjs', await viewerSource());
      for (const [name, path] of files) emit(name, await readFile(join(distribution, path)));
    },
  };
}
