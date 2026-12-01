/** Presence uses document coordinates and carries no page text. */
export interface PresenceViewport {
  blockId: string | null;
  offset: number;
}

export interface PresenceCursor {
  blockId: string;
  field: number;
  anchor: number;
  focus: number;
  x: number;
  y: number;
}

export interface PresencePosition {
  cursor: PresenceCursor | null;
  viewport: PresenceViewport | null;
}

export interface Collaborator extends PresencePosition {
  id: string;
  displayName: string;
  initials: string;
  editing: boolean;
  lastActiveAt: number;
}

export const presenceIdleMs = 5 * 60 * 1000;
