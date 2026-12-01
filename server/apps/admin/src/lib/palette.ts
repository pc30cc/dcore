import type { MessageKey } from '@/i18n/messages';
import type { Section } from './sections';

/** A section the admin may open, with the name of its group (the jump-to palette's entries). */
export interface PaletteEntry extends Section {
  group: MessageKey;
}

/**
 * Text as typed and as shown, compared loosely: case, Arabic ي and ك,
 * half-spaces and runs of spaces do not matter, nor Turkish dotted and
 * dotless i (İ lowercases to i with a combining dot, which a typed "i"
 * would never match).
 */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u0307/g, '')
    .replace(/ı/g, 'i')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The entries a query keeps, in the navigation's order, those with a word
 * that starts with it first; an empty query keeps all. Each entry is
 * matched on its words (`words`: its name and its group, as shown) and on
 * its path, so an English word finds a section in any language.
 */
export function filterEntries<E extends { path: string }>(entries: readonly E[], query: string, words: (entry: E) => readonly string[]): E[] {
  const wanted = foldText(query);
  if (wanted === '') return [...entries];
  const starts: E[] = [];
  const contains: E[] = [];
  for (const entry of entries) {
    const texts = [...words(entry), entry.path.replace(/[/-]/g, ' ')].map(foldText);
    if (texts.some((text) => text.startsWith(wanted) || text.split(' ').some((word) => word.startsWith(wanted)))) starts.push(entry);
    else if (texts.some((text) => text.includes(wanted))) contains.push(entry);
  }
  return [...starts, ...contains];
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
