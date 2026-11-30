export interface ShortcutCheckInput {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  isEditableTarget?: boolean;
}

export function isEditableEventTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    readOnly?: boolean;
  };
  const tag = (el.tagName || '').toUpperCase();
  if ((tag === 'INPUT' || tag === 'TEXTAREA') && !el.readOnly) {
    return true;
  }
  return Boolean(el.isContentEditable);
}

/**
 * Determines whether a keyboard shortcut should be blocked when viewing protected
 * read-only member group content (prevents Ctrl/Cmd+C/X/A/S/P/U and PrintScreen).
 * Allows text selection/copying inside editable search inputs.
 */
export function shouldBlockProtectedContentShortcut(
  event: ShortcutCheckInput
): boolean {
  const keyLower = (event.key || '').toLowerCase();
  const code = event.code || '';

  if (keyLower === 'printscreen' || code === 'PrintScreen') {
    return true;
  }

  const hasModifier = Boolean(event.ctrlKey || event.metaKey);
  if (!hasModifier) return false;

  // Always block Print, Save, and View-Source globally in protected mode
  if (keyLower === 'p' || keyLower === 's' || keyLower === 'u') {
    return true;
  }

  // Block Copy, Cut, Select-All outside editable inputs (e.g. search bar)
  if (!event.isEditableTarget && (keyLower === 'c' || keyLower === 'x' || keyLower === 'a')) {
    return true;
  }

  return false;
}
