/**
 * Text as typed and as shown, compared loosely: case, Arabic ي and ك, the
 * hat of آ and a hamza («ادم», «جزییات»), half-spaces and runs of spaces do
 * not matter, nor Turkish dotted and dotless i (İ lowercases
 * to i with a combining dot, which a typed "i" would never match).
 */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u0307/g, '')
    .replace(/ı/g, 'i')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[آأإ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/[ۀة]/g, 'ه')
    .replace(/ئ/g, 'ی')
    .replace(/ء|\u0654/g, '')
    .replace(/\u200c/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether this computer's shortcuts use ⌘ rather than Ctrl. */
export function isApple(platform: string = typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/**
 * The palette's shortcut: ⌘K on a Mac (where Ctrl+K deletes to the end of
 * the line in a text field), Ctrl+K elsewhere, with no other modifier. The
 * K is read by its place on the keyboard, so a Persian layout (which types
 * «ن» there) opens it too.
 */
export function isPaletteKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, apple: boolean = isApple()): boolean {
  const modifier = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!modifier || event.altKey || event.shiftKey) return false;
  return event.code ? event.code === 'KeyK' : event.key.toLowerCase() === 'k';
}

/** The section a path belongs to: the longest section path it is in (the dashboard only for the root). */
export function sectionOf<E extends { path: string }>(pathname: string, entries: readonly E[]): E | null {
  const path = pathname.replace(/^\/+|\/+$/g, '');
  let found: E | null = null;
  for (const entry of entries) {
    const inside = entry.path === '' ? path === '' : path === entry.path || path.startsWith(`${entry.path}/`);
    if (inside && (found === null || entry.path.length > found.path.length)) found = entry;
  }
  return found;
}
