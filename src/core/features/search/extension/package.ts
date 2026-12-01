import { strToU8, zipSync } from 'fflate';
import manifest from './browser/manifest.json?raw';
import html from './browser/popup.html?raw';
import css from './browser/popup.css?raw';
import js from './browser/popup.js?raw';

export function extensionZip(workspace: URL) {
  const baseManifest = JSON.parse(manifest);
  const workspaceLabel = `Slate Search — ${workspace.host}`;
  const workspaceManifest = {
    ...baseManifest,
    name: workspaceLabel.length > 75 ? workspaceLabel.slice(0, 74) + '…' : workspaceLabel,
    action: { ...baseManifest.action, default_title: `Slate Search — ${workspace.origin}` },
    homepage_url: new URL('/docs/browser-search', workspace).href,
    host_permissions: [`${workspace.protocol}//${workspace.hostname}/*`],
  };
  return zipSync({
    'manifest.json': strToU8(JSON.stringify(workspaceManifest, null, 2) + '\n'),
    'popup.html': strToU8(html),
    'popup.css': strToU8(css),
    'popup.js': strToU8(js),
  }).buffer as ArrayBuffer;
}
