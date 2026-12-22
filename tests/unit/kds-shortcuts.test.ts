import { describe, expect, it } from 'vitest';
import {
  canAdvanceTicket,
  isEditableTarget,
  KDS_SHORTCUT_REFERENCE,
  nextFocusIndex,
  nextKitchenStatus,
  resolveKdsShortcut,
} from '@/components/kitchen/kds-shortcuts';

describe('resolveKdsShortcut', () => {
  it('maps navigation and action keys', () => {
    expect(resolveKdsShortcut({ key: 'j' })).toEqual({ type: 'move', delta: 1 });
    expect(resolveKdsShortcut({ key: 'ArrowDown' })).toEqual({ type: 'move', delta: 1 });
    expect(resolveKdsShortcut({ key: 'k' })).toEqual({ type: 'move', delta: -1 });
    expect(resolveKdsShortcut({ key: 'ArrowUp' })).toEqual({ type: 'move', delta: -1 });
    expect(resolveKdsShortcut({ key: 'g' })).toEqual({ type: 'first' });
    expect(resolveKdsShortcut({ key: 'G' })).toEqual({ type: 'last' });
    expect(resolveKdsShortcut({ key: 'Enter' })).toEqual({ type: 'select' });
    expect(resolveKdsShortcut({ key: 'a' })).toEqual({ type: 'advance' });
    expect(resolveKdsShortcut({ key: 'r' })).toEqual({ type: 'refresh' });
    expect(resolveKdsShortcut({ key: '/' })).toEqual({ type: 'focus-search' });
    expect(resolveKdsShortcut({ key: '?' })).toEqual({ type: 'toggle-help' });
  });

  it('only closes help on Escape while help is open', () => {
    expect(resolveKdsShortcut({ key: 'Escape' }, { helpOpen: true })).toEqual({
      type: 'close-help',
    });
    expect(resolveKdsShortcut({ key: 'Escape' })).toBeNull();
  });

  it('never claims browser/OS modifier combinations', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      expect(resolveKdsShortcut({ key: 'r', [mod]: true })).toBeNull();
      expect(resolveKdsShortcut({ key: 'j', [mod]: true })).toBeNull();
      expect(resolveKdsShortcut({ key: 'Enter', [mod]: true })).toBeNull();
    }
  });

  it('ignores every shortcut while typing in an editable field', () => {
    for (const key of ['j', 'k', 'a', 'r', '/', '?', 'Enter', 'Escape']) {
      expect(resolveKdsShortcut({ key }, { editable: true, helpOpen: true })).toBeNull();
    }
  });

  it('returns null for unrelated keys', () => {
    expect(resolveKdsShortcut({ key: 'x' })).toBeNull();
    expect(resolveKdsShortcut({ key: 'Tab' })).toBeNull();
    expect(resolveKdsShortcut({ key: ' ' })).toBeNull();
  });
});

describe('isEditableTarget', () => {
  it('detects inputs, textareas, selects and contenteditable', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(
      isEditableTarget({ tagName: 'SPAN', closest: () => ({}) })
    ).toBe(true);
  });

  it('leaves normal board elements alone', () => {
    expect(isEditableTarget({ tagName: 'ARTICLE', closest: () => null })).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
    expect(isEditableTarget('INPUT')).toBe(false);
  });
});

describe('nextFocusIndex', () => {
  it('moves and wraps at both ends', () => {
    expect(nextFocusIndex(0, 3, 1)).toBe(1);
    expect(nextFocusIndex(2, 3, 1)).toBe(0);
    expect(nextFocusIndex(0, 3, -1)).toBe(2);
    expect(nextFocusIndex(1, 3, -1)).toBe(0);
  });

  it('starts from an end when nothing is focused', () => {
    expect(nextFocusIndex(-1, 3, 1)).toBe(0);
    expect(nextFocusIndex(-1, 3, -1)).toBe(2);
    expect(nextFocusIndex(9, 3, 1)).toBe(0);
  });

  it('has nowhere to go on an empty board', () => {
    expect(nextFocusIndex(-1, 0, 1)).toBe(-1);
    expect(nextFocusIndex(0, 0, -1)).toBe(-1);
  });
});

describe('advance permission rules', () => {
  it('only advances through the kitchen-owned transitions', () => {
    expect(nextKitchenStatus('PLACED')).toBe('ACCEPTED');
    expect(nextKitchenStatus('ACCEPTED')).toBe('PREPARING');
    expect(nextKitchenStatus('PREPARING')).toBe('READY');
    // Floor staff own everything after READY; terminal states never move.
    for (const status of ['READY', 'SERVED', 'COMPLETED', 'CANCELLED'] as const) {
      expect(nextKitchenStatus(status)).toBeNull();
    }
  });

  it('refuses while that ticket is busy or nothing is focused', () => {
    expect(canAdvanceTicket({ id: 't1', status: 'PLACED' }, null)).toBe(true);
    expect(canAdvanceTicket({ id: 't1', status: 'PLACED' }, 't1')).toBe(false);
    expect(canAdvanceTicket({ id: 't1', status: 'PLACED' }, 't2')).toBe(true);
    expect(canAdvanceTicket({ id: 't1', status: 'READY' }, null)).toBe(false);
    expect(canAdvanceTicket(null, null)).toBe(false);
    expect(canAdvanceTicket(undefined, null)).toBe(false);
  });
});

describe('shortcut reference', () => {
  it('documents every action the resolver can return', () => {
    const documented = KDS_SHORTCUT_REFERENCE.map((s) => s.keys).join(' ');
    for (const key of ['j', 'k', 'Enter', 'a', 'r', '/', '?', 'Esc']) {
      expect(documented).toContain(key);
    }
  });
});
