import type { OrderStatus } from '@/services/orders/logic';

/**
 * Pure keyboard-shortcut logic for the Kitchen Display System.
 *
 * Kept free of DOM/React so the rules (editable-field suppression,
 * modifier rejection, focus movement, which status a shortcut may
 * advance to) are unit-testable without rendering the board. The board
 * component owns the actual keydown listener and side effects.
 */

export type KdsShortcutAction =
  | { type: 'move'; delta: 1 | -1 }
  | { type: 'first' }
  | { type: 'last' }
  | { type: 'select' }
  | { type: 'advance' }
  | { type: 'refresh' }
  | { type: 'focus-search' }
  | { type: 'toggle-help' }
  | { type: 'close-help' };

export interface KdsKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export const KDS_SHORTCUT_REFERENCE: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: 'j / ↓', action: 'Next ticket' },
  { keys: 'k / ↑', action: 'Previous ticket' },
  { keys: 'g / G', action: 'First / last ticket' },
  { keys: 'Enter', action: 'Select focused ticket (does not change status)' },
  { keys: 'a', action: 'Advance focused ticket to its next status' },
  { keys: 'r', action: 'Refresh the board' },
  { keys: '/', action: 'Jump to ticket search' },
  { keys: '?', action: 'Show / hide this shortcut reference' },
  { keys: 'Esc', action: 'Close the shortcut reference' },
];

/**
 * True when keyboard focus is somewhere the user is typing, so board
 * shortcuts must stay out of the way. Accepts a structural subset of
 * EventTarget so tests don't need a DOM.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    closest?: unknown;
  };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  // Rich-text editors nest editable regions; the focused node itself may
  // be a plain child of a contenteditable ancestor.
  if (typeof el.closest === 'function') {
    try {
      return Boolean(
        (el.closest as (selector: string) => unknown).call(
          target,
          'input, textarea, select, [contenteditable="true"]'
        )
      );
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Map a keydown to a board action, or null when the key is not ours.
 * Browser/OS combinations (Ctrl/Cmd/Alt + anything) are never claimed,
 * and plain typing keys only count outside editable fields — the caller
 * checks isEditableTarget first, this stays as a second guard via the
 * `editable` flag so the rule is testable in one place.
 */
export function resolveKdsShortcut(
  event: KdsKeyEvent,
  options: { editable?: boolean; helpOpen?: boolean } = {}
): KdsShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (options.editable) return null;

  switch (event.key) {
    case 'j':
    case 'ArrowDown':
      return { type: 'move', delta: 1 };
    case 'k':
    case 'ArrowUp':
      return { type: 'move', delta: -1 };
    case 'g':
      return { type: 'first' };
    case 'G':
      return { type: 'last' };
    case 'Enter':
      return { type: 'select' };
    case 'a':
      return { type: 'advance' };
    case 'r':
      return { type: 'refresh' };
    case '/':
      return { type: 'focus-search' };
    case '?':
      return { type: 'toggle-help' };
    case 'Escape':
      return options.helpOpen ? { type: 'close-help' } : null;
    default:
      return null;
  }
}

/**
 * Next focused index when moving through the visible tickets. Wraps at
 * both ends so holding j cycles the board; from "nothing focused"
 * (-1) j lands on the first ticket and k on the last.
 */
export function nextFocusIndex(current: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/**
 * The status the advance shortcut (and the on-card button) moves a
 * ticket to, or null when kitchen staff have no further action. This
 * only names the target — the status API still runs its existing
 * validation/permission checks, and the board refuses while a
 * transition for that ticket is already in flight.
 */
export function nextKitchenStatus(status: OrderStatus): OrderStatus | null {
  switch (status) {
    case 'PLACED':
      return 'ACCEPTED';
    case 'ACCEPTED':
      return 'PREPARING';
    case 'PREPARING':
      return 'READY';
    default:
      return null;
  }
}

export function canAdvanceTicket(
  ticket: { id: string; status: OrderStatus } | null | undefined,
  busyId: string | null
): ticket is { id: string; status: OrderStatus } {
  return Boolean(ticket) && busyId !== ticket!.id && nextKitchenStatus(ticket!.status) !== null;
}
