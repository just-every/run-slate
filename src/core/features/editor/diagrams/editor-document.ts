import { diagramEditorPath } from './content';

export function diagramEditorDocument(url: URL) {
  const nonce = crypto.randomUUID();
  const assets = `${url.origin}${diagramEditorPath}`;
  // The iframe has an opaque origin, even when opened directly. It can load
  // only the bundled editor assets, with no access to Slate's APIs or cookies.
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>diagrams.net editor</title>
<link rel="stylesheet" href="styles/grapheditor.css">
<script src="js/bootstrap.js"></script>
<script nonce="${nonce}">
  urlParams = {
    embed: '1', proto: 'json', configure: '1', offline: '1', local: '1', stealth: '1',
    noDevice: '1', suppressNewWindows: '1', lang: 'en'
  };
  // The editor's suppressNewWindows flag still permits _self navigation.
  // Keep links in the editable source without following them from this frame.
  const startEditor = checkAllLoaded;
  checkAllLoaded = function () {
    if (mxScriptsLoaded && mxWinLoaded) {
      Graph.prototype.openLink = function () { return window; };
    }
    startEditor();
  };
  for (const type of ['click', 'auxclick']) {
    document.addEventListener(type, event => {
      if (event.target.closest && event.target.closest('a[href]')) event.preventDefault();
    }, true);
  }
</script>
</head>
<body class="geEditor geClassic">
<div id="geInfo"><p id="geStatus">Loading diagrams.net…</p></div>
<script src="js/main.js"></script>
</body>
</html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': [
        "default-src 'none'", "sandbox allow-scripts", "base-uri 'none'",
        `frame-ancestors ${url.origin}`, "form-action 'none'",
        `script-src ${assets} 'nonce-${nonce}'`, `style-src ${assets} 'unsafe-inline'`,
        `connect-src ${assets}`, `img-src ${assets} data: blob:`, `font-src ${assets} data:`,
      ].join('; '),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
