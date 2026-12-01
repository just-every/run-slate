import { InitialResourcesContext } from "./InitialResources";
import { useContext, useEffect, useRef, useState } from "react";
import { request, mutate, operationKey } from "./transport";
import type { DocumentView } from "./content";
import type { Resource } from "./useResource";

/** Collaboration reads share the page's authoritative access and response ordering boundary. */
export function useCollaboration(pageId: string, read: Resource<DocumentView>["read"], canEdit: boolean, reconnect: () => void) {
  const initial=useContext(InitialResourcesContext);
  const snapshot=useRef(initial[`/api/collaboration/${pageId}?after=0`] as {events:{sequence:number}[];presence:{id:string;displayName:string;initials:string}[]}|undefined);
  const opened=useRef(initial[`/api/pages/${pageId}/opened`] as {sessionId:string}|undefined);
  const resume = useRef(reconnect);
  resume.current = reconnect;
  const [presence, setPresence] = useState<
    { id: string; displayName: string; initials: string }[]
  >([...new Map((snapshot.current?.presence??[]).map(person=>[person.id,person])).values()]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let retry: ReturnType<typeof setTimeout>;
    let socket: WebSocket | undefined;
    let reconnecting = false;
    let retryDelay = 500;
    const sessionId = opened.current?.sessionId ?? operationKey();
    let sequence = Math.max(0,...(snapshot.current?.events.map(event=>event.sequence)??[])), lastPresence = opened.current ? Date.now() : 0;
    function refresh(renewPresence = false) {
      return read(async signal => {
        const current = () => {
          if (!alive || signal.aborted) throw new DOMException("Collaboration read retired", "AbortError");
        };
        current();
        // Retire background state through the read's signal and sequence fence,
        // while allowing a healthy transport to settle across navigation.
        if (renewPresence && Date.now() - lastPresence > 10000) {
          await mutate(`/api/collaboration/${pageId}/presence`, { sessionId, cursor: null }, "POST");
          lastPresence = Date.now();
          current();
        }
        const result = await request<{
          document: DocumentView;
          events: { sequence: number }[];
          presence: typeof presence;
        }>(`/api/collaboration/${pageId}?after=${sequence}`);
        if (alive && !signal.aborted) {
          setPresence([...new Map(result.presence.map(person=>[person.id,person])).values()]);
          sequence = Math.max(sequence, ...result.events.map(event=>event.sequence));
        }
        return result.document;
      });
    }
    async function update() {
      const started = Date.now();
      await refresh(true);
      // Keep the three-second dispatch cadence without overlapping reads.
      // Waiting three seconds after completion adds transport time each turn.
      if (alive) timer = setTimeout(update, Math.max(0, 3000 - (Date.now() - started)));
    }
    function connect() {
      if (!alive || !canEdit || !navigator.onLine || socket) return;
      clearTimeout(retry);
      const url = new URL(`/api/collaboration/${encodeURIComponent(pageId)}/socket?mode=edit`, window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const connection = new WebSocket(url);
      socket = connection;
      connection.addEventListener("open", async () => {
        if (!alive || socket !== connection) return;
        retryDelay = 500;
        if (!reconnecting) return;
        let stillEditing = false;
        const installed = await read(async () => {
          const document = await request<DocumentView>(`/api/pages/${encodeURIComponent(pageId)}`);
          stillEditing = document.permissions.canEdit;
          return document;
        });
        if (alive && socket === connection && installed && stillEditing) {
          reconnecting = false;
          resume.current();
        }
      });
      connection.addEventListener("message", () => {
        if (alive && socket === connection) void refresh();
      });
      connection.addEventListener("close", event => {
        if (!alive || socket !== connection) return;
        socket = undefined;
        reconnecting = true;
        if (event.code === 1008) {
          void refresh();
          return;
        }
        retry = setTimeout(connect, retryDelay);
        retryDelay = Math.min(2 * retryDelay, 15000);
      });
    }
    const offline = () => socket?.close();
    if (canEdit) {
      connect();
      window.addEventListener("online", connect);
      window.addEventListener("offline", offline);
    }
    // The SSR snapshot already read the current document and presence. Start
    // the ordinary polling cadence from that read, rather than repeat it.
    if(snapshot.current)timer=setTimeout(update,3000);else void update();
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(retry);
      socket?.close();
      window.removeEventListener("online", connect);
      window.removeEventListener("offline", offline);
    };
  }, [pageId,read,canEdit]);
  return { presence };
}
