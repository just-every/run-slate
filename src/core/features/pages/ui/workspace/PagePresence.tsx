import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLivePresence } from '../../../../client/useCollaboration';
import { presenceIdleMs, type Collaborator } from '../../../collaboration/presence';
import { followPresenceViewport, readPresenceCursor, readPresenceViewport, renderPresenceCursor } from './presence-positions';

const colors = ['#974515', '#2e5d9f', '#8c3870', '#21745a', '#5550a0', '#8c4c31', '#356468', '#9d3e46'];

function colorFor(id: string): CSSProperties {
  let hash = 0;
  for (const character of id) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return {'--collaborator-color': colors[hash % colors.length]} as CSSProperties;
}

function CursorLayer({body, collaborators}: {body: HTMLElement; collaborators: Collaborator[]}) {
  const [positions, setPositions] = useState<{person: Collaborator; geometry: NonNullable<ReturnType<typeof renderPresenceCursor>>}[]>([]);
  useLayoutEffect(() => {
    let frame: number;
    const measure = () => {
      setPositions(collaborators.flatMap(person => {
        const geometry = person.cursor && renderPresenceCursor(body, person.cursor);
        return geometry ? [{person, geometry}] : [];
      }));
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new MutationObserver(records => {
      if (records.some(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return !target?.closest('.collaborator-cursors');
      })) refresh();
    });
    observer.observe(body, {childList: true, subtree: true, characterData: true});
    const size = new ResizeObserver(refresh);
    size.observe(body);
    window.addEventListener('resize', refresh);
    body.addEventListener('scroll', refresh, true);
    return () => {
      observer.disconnect();
      size.disconnect();
      window.removeEventListener('resize', refresh);
      body.removeEventListener('scroll', refresh, true);
      cancelAnimationFrame(frame);
    };
  }, [body, collaborators]);

  return createPortal(<div className="collaborator-cursors" aria-hidden="true">
    {positions.map(({person, geometry}) => <div key={person.id} style={colorFor(person.id)}>
      {geometry.selection.map((style, index) => <span key={index} className="collaborator-selection" style={style}/>)}
      <span className="collaborator-cursor" style={{left: geometry.left, top: geometry.top, height: geometry.height}}>
        <span>{person.displayName}</span>
      </span>
    </div>)}
  </div>, body);
}

export function PagePresence({pageId, memberId, article, body, canEdit, visibleRevision}: {
  pageId: string;
  memberId: string;
  article: RefObject<HTMLElement | null>;
  body: RefObject<HTMLDivElement | null>;
  canEdit: boolean;
  visibleRevision: string;
}) {
  const {snapshot, sendPosition} = useLivePresence(pageId);
  const [following, setFollowing] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const collaborators = snapshot?.collaborators;
  const clockOffset = snapshot?.clockOffset;
  const editing = useMemo(() => collaborators?.filter(person => person.id !== memberId && person.cursor) ?? [], [collaborators, memberId]);
  const leader = collaborators?.find(person => person.id === following);
  const leaderBlock = leader?.viewport?.blockId;
  const leaderOffset = leader?.viewport?.offset;

  useEffect(() => {
    if (clockOffset === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [clockOffset]);

  useEffect(() => {
    if (following && !leader) setFollowing(null);
  }, [following, leader]);

  useEffect(() => {
    if (leaderOffset === undefined || !article.current) return;
    followPresenceViewport(article.current, body.current, {blockId: leaderBlock ?? null, offset: leaderOffset});
  }, [article, body, following, leaderBlock, leaderOffset, visibleRevision]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous = '';
    let lastActive = Date.now();
    let active = false;
    const send = () => {
      timer = undefined;
      if (!article.current) return;
      const position = {
        cursor: canEdit ? readPresenceCursor(body.current) : null,
        viewport: following ? null : readPresenceViewport(article.current, body.current),
      };
      const encoded = JSON.stringify(position);
      if (encoded !== previous || active) sendPosition(position, active);
      if (active) lastActive = Date.now();
      previous = encoded;
      active = false;
    };
    const schedule = () => { timer ??= setTimeout(send, 40); };
    const activity = (event: Event) => {
      if (event.isTrusted) active = true;
      schedule();
    };
    const pointer = (event: PointerEvent) => {
      if (Date.now() - lastActive >= 5000) activity(event);
    };
    const scrollGesture = (event: Event) => {
      activity(event);
      if (event.isTrusted && following) setFollowing(null);
    };
    const keys = (event: KeyboardEvent) => {
      activity(event);
      if (following && ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) {
        setFollowing(null);
      }
    };
    const listeners = new AbortController();
    const options = {signal: listeners.signal, passive: true};
    document.addEventListener('selectionchange', schedule, options);
    document.addEventListener('focusin', schedule, options);
    document.addEventListener('focusout', schedule, options);
    document.addEventListener('input', activity, options);
    document.addEventListener('pointerdown', activity, options);
    document.addEventListener('pointermove', pointer, options);
    document.addEventListener('keydown', keys, options);
    window.addEventListener('wheel', scrollGesture, options);
    window.addEventListener('touchmove', scrollGesture, options);
    window.addEventListener('scroll', schedule, options);
    window.addEventListener('resize', schedule, options);
    schedule();
    return () => {
      listeners.abort();
      clearTimeout(timer);
    };
  }, [article, body, canEdit, following, sendPosition]);

  if (!collaborators || collaborators.length < 2) return null;
  return <>
    <p className="muted collaborator-list">
      Here now:{' '}
      {collaborators.map(person => {
        const status = now + (clockOffset ?? 0) - person.lastActiveAt > presenceIdleMs
          ? 'Idle' : person.editing ? 'Editing' : 'Viewing';
        const label = <><span className="collaborator-avatar" aria-hidden="true">{person.initials}</span>
          {person.displayName} <span className="collaborator-status">{status}</span></>;
        const style = colorFor(person.id);
        return person.id === memberId
          ? <span className="collaborator-chip" key={person.id} style={style}>{label}</span>
          : <button type="button" className="collaborator-chip" key={person.id} style={style}
              aria-label={`${following === person.id ? 'Stop following' : 'Follow'} ${person.displayName}, ${status.toLowerCase()}`}
              aria-pressed={following === person.id}
              onClick={() => setFollowing(following === person.id ? null : person.id)}>{label}</button>;
      })}
    </p>
    {leader && <button type="button" className="collaborator-stop tool" onClick={() => setFollowing(null)}>
      Stop following {leader.displayName}
    </button>}
    {body.current && editing.length > 0 && <CursorLayer body={body.current} collaborators={editing}/>}
  </>;
}
