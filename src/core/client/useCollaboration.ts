import { InitialResourcesContext } from "./InitialResources";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { request, mutate, operationKey } from "./transport";
import type { DocumentView } from "./content";
import type { Resource } from "./useResource";
import type { Collaborator, PresencePosition } from "../features/collaboration/presence";

/** Collaboration reads share the page's authoritative access and response ordering boundary. */
export function useCollaboration(pageId: string, read: Resource<DocumentView>["read"]) {
  const initial=useContext(InitialResourcesContext);
  const snapshot=useRef(initial[`/api/collaboration/${pageId}?after=0`] as {events:{sequence:number}[]}|undefined);
  const opened=useRef(initial[`/api/pages/${pageId}/opened`] as {sessionId:string}|undefined);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const sessionId = opened.current?.sessionId ?? operationKey();
    let sequence = Math.max(0,...(snapshot.current?.events.map(event=>event.sequence)??[])), lastPresence = opened.current ? Date.now() : 0;
    async function update() {
      const started = Date.now();
      await read(async signal => {
        const current = () => {
          if (!alive || signal.aborted) throw new DOMException("Collaboration read retired", "AbortError");
        };
        current();
        // Retire background state through the read's signal and sequence fence,
        // while allowing a healthy transport to settle across navigation.
        if (Date.now() - lastPresence > 10000) {
          await mutate(`/api/collaboration/${pageId}/presence`, { sessionId, cursor: null }, "POST");
          lastPresence = Date.now();
          current();
        }
        const result = await request<{
          document: DocumentView;
          events: { sequence: number }[];
        }>(`/api/collaboration/${pageId}?after=${sequence}`);
        if (alive && !signal.aborted) {
          sequence = Math.max(sequence, ...result.events.map(event=>event.sequence));
        }
        return result.document;
      });
      // Keep the three-second dispatch cadence without overlapping reads.
      // Waiting three seconds after completion adds transport time each turn.
      if (alive) timer = setTimeout(update, Math.max(0, 3000 - (Date.now() - started)));
    }
    // The SSR snapshot already read the current document and presence. Start
    // the ordinary polling cadence from that read, rather than repeat it.
    if(snapshot.current)timer=setTimeout(update,3000);else void update();
    return () => { alive = false; clearTimeout(timer); };
  }, [pageId,read]);
}


interface PresenceSnapshot {
  type: 'presence';
  collaborators: Collaborator[];
  observedAt: number;
}

/** Live positions use a separate, authenticated socket so position updates never replace document state. */
export function useLivePresence(pageId: string) {
  const [snapshot, setSnapshot] = useState<{collaborators: Collaborator[]; clockOffset: number}>();
  const connection = useRef<WebSocket | null>(null);
  const latest = useRef<PresencePosition | undefined>(undefined);
  const sendPosition = useCallback((position: PresencePosition, active: boolean) => {
    latest.current = position;
    const socket = connection.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({type: 'presence', ...position, active}));
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const url = new URL(`/api/collaboration/${encodeURIComponent(pageId)}/presence/socket`, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    function connect() {
      const socket = new WebSocket(url);
      connection.current = socket;
      let clockOffset: number | undefined;
      let lastRoster = '';
      socket.onopen = () => {
        if (latest.current) sendPosition(latest.current, false);
      };
      socket.onmessage = event => {
        if (stopped || connection.current !== socket || typeof event.data !== 'string') return;
        const data = JSON.parse(event.data) as PresenceSnapshot;
        if (data.type !== 'presence') return;
        retries = 0;
        clockOffset ??= data.observedAt - Date.now();
        const roster = JSON.stringify(data.collaborators);
        if (roster === lastRoster) return;
        lastRoster = roster;
        setSnapshot({collaborators: data.collaborators, clockOffset});
      };
      socket.onclose = event => {
        if (stopped || connection.current !== socket) return;
        connection.current = null;
        setSnapshot(undefined);
        if (event.code !== 1008) {
          timer = setTimeout(connect, Math.min(1000 * 2 ** retries, 15000));
          retries++;
        }
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      connection.current?.close();
      connection.current = null;
    };
  }, [pageId, sendPosition]);

  return {snapshot, sendPosition};
}
