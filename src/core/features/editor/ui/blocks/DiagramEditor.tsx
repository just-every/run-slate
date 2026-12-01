import { Dialog, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../../ui';
import { blankDiagram, diagramEditorPath, type DiagramContent } from '../../diagrams/content';
import { diagramSchema } from '../../diagrams/validation';

const exportTimeout = 15000;
const svgPrefix = 'data:image/svg+xml;base64,';

export function DiagramEditor({ source, onClose, onSave }: {
  source: string | null;
  onClose: () => void;
  onSave: (content: DiagramContent) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const initialSource = useRef(source ?? blankDiagram);
  const pending = useRef<number | undefined>(undefined);
  const save = useRef(onSave);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  save.current = onSave;

  useEffect(() => {
    let initialized = false;
    const receive = (event: MessageEvent) => {
      // The iframe's sandbox gives it an opaque origin. Only this particular
      // window can initialize or return a document to the page.
      if (event.origin !== 'null' || event.source !== frame.current?.contentWindow || typeof event.data !== 'string') return;
      let message: { event?: string; xml?: string; data?: string };
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.event === 'configure') {
        frame.current?.contentWindow?.postMessage(JSON.stringify({
          action: 'configure', config: { simpleLabels: true },
        }), '*');
      } else if (message.event === 'init' && !initialized) {
        initialized = true;
        frame.current?.contentWindow?.postMessage(JSON.stringify({
          action: 'load', xml: initialSource.current, noSaveBtn: 1, noExitBtn: 1,
        }), '*');
      } else if (message.event === 'load' && initialized) {
        clearTimeout(loadTimeout);
        setReady(true);
        setError('');
      } else if (message.event === 'export' && pending.current !== undefined) {
        clearTimeout(pending.current);
        pending.current = undefined;
        setSaving(false);
        try {
          if (typeof message.xml !== 'string' || typeof message.data !== 'string' || !message.data.startsWith(svgPrefix))
            throw new Error('Expected an SVG export.');
          const svg = new TextDecoder().decode(Uint8Array.from(atob(message.data.slice(svgPrefix.length)), character => character.charCodeAt(0)));
          save.current(diagramSchema.parse({ source: message.xml, preview: svg }));
        } catch {
          setError('The diagram preview could not be saved. Try reducing the diagram size and save again.');
        }
      }
    };
    window.addEventListener('message', receive);
    const loadTimeout = window.setTimeout(() => setError('The diagram editor is taking too long to load. Close it and try again.'), exportTimeout);
    return () => {
      window.removeEventListener('message', receive);
      clearTimeout(loadTimeout);
      clearTimeout(pending.current);
    };
  }, []);

  function exportDiagram() {
    if (!ready || pending.current !== undefined) return;
    setSaving(true);
    setError('');
    pending.current = window.setTimeout(() => {
      pending.current = undefined;
      setSaving(false);
      setError('The diagram preview did not finish. Try saving again.');
    }, exportTimeout);
    frame.current?.contentWindow?.postMessage(JSON.stringify({
      action: 'export', format: 'svg', embedImages: false, embedFonts: false, theme: 'light', border: 8,
    }), '*');
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogPortal>
      <DialogOverlay className="fixed inset-0 z-50 bg-black/50" />
      <DialogContent
        className="fixed inset-0 z-50 m-auto flex h-full w-full max-w-[96rem] flex-col gap-3 bg-surface p-4 shadow-xl sm:h-[92dvh] sm:w-[96vw] sm:rounded-xl"
        onPointerDownOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => event.preventDefault()}
      >
        <DialogTitle className="text-lg font-semibold">Diagram editor</DialogTitle>
        <DialogDescription className="sr-only">Draw with diagrams.net, then save the diagram to this page.</DialogDescription>
        <iframe ref={frame} src={diagramEditorPath} title="diagrams.net editor" sandbox="allow-scripts" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 rounded border" />
        {error && <p role="alert">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          {!ready && !error && <p role="status">Loading diagram editor…</p>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || saving} onClick={exportDiagram}>{saving ? 'Preparing preview…' : 'Save diagram'}</Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </Dialog>;
}
