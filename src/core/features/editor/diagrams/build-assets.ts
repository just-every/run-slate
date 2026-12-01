import { copyFileSync, createReadStream, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative } from 'node:path';
import { contentType } from 'mime-types';
import type { Plugin } from 'vite';
import { diagramAssetHeaders, diagramEditorPath } from './content.ts';

const require = createRequire(import.meta.url);

export function diagramEditorAssets(): Plugin {
  // This pinned package distributes the built Apache-2.0 diagrams.net editor.
  // Copy only its drawio runtime, including its licenses. Its MCP server and
  // shell are never imported, executed or included in a Slate build.
  const root = join(dirname(require.resolve('@next-ai-drawio/mcp-server/package.json')), 'dist/drawio');
  const files = new Map(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith('.') && !entry.name.endsWith('.html'))
    .map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [relative(root, file) + (entry.name === 'LICENSE' ? '.txt' : ''), file];
    }));
  return {
    name: 'slate:diagram-editor-assets',
    configureServer(server) {
      server.middlewares.use(diagramEditorPath.slice(0, -1), (request, response, next) => {
        let path: string;
        try { path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname.slice(1)); }
        catch { return next(); }
        const file = files.get(path);
        if (!file) return next();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method ?? '')) return next();
        for (const [name, value] of Object.entries(diagramAssetHeaders)) response.setHeader(name, value);
        if (request.method === 'OPTIONS') {
          response.statusCode = 204;
          return response.end();
        }
        response.setHeader('Content-Type', contentType(extname(path)) || 'application/octet-stream');
        if (request.method === 'HEAD') return response.end();
        createReadStream(file).pipe(response);
      });
    },
    writeBundle({ dir }) {
      if (this.environment.name !== 'client' || !dir) return;
      for (const [path, file] of files) {
        const target = join(dir, diagramEditorPath.slice(1), path);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(file, target);
      }
    },
  };
}
