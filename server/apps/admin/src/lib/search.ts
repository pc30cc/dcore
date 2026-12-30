import { brakeIds, controlIds, controlOf, type AdminUserSearchResult, type ControlId } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { controlHint, controlTitle, partName, screenName } from '@/components/control/words';
import { hasMessage, type Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { foldText } from './palette';
import type { Place, Section } from './sections';

/**
 * The search over the whole panel (Ctrl+K): its pages by their names and by
 * the words people use for them, the app's controls by what they change,
 * and the app's own people by name.
 */

export type FoundUser = AdminUserSearchResult['items'][number];

export type Found =
  | { kind: 'page'; key: string; section: Section; place: Place; name: string; under: string }
  | { kind: 'control'; key: string; id: ControlId; to: string; name: string; under: string }
  | { kind: 'person'; key: string; user: FoundUser }
  /** The people's own page, with what was typed: a number or an order is looked up there, on purpose, never letter by letter. */
  | { kind: 'people'; key: string; query: string };

interface Entry {
  found: Found;
  /** What it is called: a match here comes first. */
  names: readonly string[];
  /** What else people call it, and where it is. */
  words: readonly string[];
}

/** Words people use for a page besides its name (`search.page.<path>`, a list with commas). */
function pageWords(t: Translate, path: string): string[] {
  const key = `search.page.${path === '' ? 'today' : path.replaceAll('/', '.')}`;
  return hasMessage(key) ? t(key).split(/[,،]/) : [];
}

function controlWords(t: Translate, id: ControlId): string[] {
  const key = `control.${id}.words`;
  return hasMessage(key) ? t(key).split(/[,،]/) : [];
}

/** Everything that can be found without asking the server; the brakes are things to do for who may close them (`canClose`). */
export function entriesOf(places: readonly Place[], t: Translate, withControls: boolean, canClose = false): Entry[] {
  const pages = places.flatMap((place) =>
    place.sections.map((section): Entry => {
      const name = t(section.label);
      const under = t(place.label);
      return {
        found: { kind: 'page', key: `page-${section.path}`, section, place, name, under: name === under ? '' : under },
        names: [name],
        words: [under, ...pageWords(t, section.path), section.path.replace(/[/-]/g, ' ')],
      };
    }),
  );
  if (!withControls) return pages;
  const controls = controlIds.filter((id) => !canClose || controlOf(id).screen !== 'brakes').map((id): Entry => {
    const { screen, ...control } = controlOf(id);
    const name = controlTitle(t, id);
    const parts = control.kind === 'order' ? control.parts : control.kind === 'choice' ? control.options : [];
    return {
      found: { kind: 'control', key: `control-${id}`, id, to: `/control/${screen}#${id}`, name, under: screenName(t, screen) },
      names: [name],
      words: [screenName(t, screen), ...controlWords(t, id), ...parts.map((part) => partName(t, id, part)), controlHint(t, id)],
    };
  });
  if (!canClose) return [...pages, ...controls];
  const under = screenName(t, 'brakes');
  // «ثبت‌نام تازه را ببند» asks at once for how long; found by the name, and by whatever finds the page of the brakes.
  const brakes = brakeIds.map((id): Entry => {
    const name = t('search.brake.close', { name: controlTitle(t, id) });
    return { found: { kind: 'control', key: `brake-${id}`, id, to: `/control/brakes?close=${id}`, name, under }, names: [controlTitle(t, id)], words: [name, under, ...controlWords(t, id), ...pageWords(t, 'control/brakes')] };
  });
  return [...pages, ...controls, ...brakes];
}

/** How well a query sits in a text: 3 it begins with it, 2 one of its words does, 1 it is somewhere in it, 0 not at all. */
function sits(text: string, wanted: string): number {
  const folded = foldText(text);
  if (folded.startsWith(wanted)) return 3;
  if (folded.split(' ').some((word) => word.startsWith(wanted))) return 2;
  return folded.includes(wanted) ? 1 : 0;
}

/**
 * What a query finds, best first: a name that begins with it, a word of the
 * name, a word people use for it, something said about it, and last where
 * each word of the query lies somewhere («ثبت‌نام را ببند»). Each keeps the
 * menu's order among its equals. An empty query finds the pages.
 */
export function find(entries: readonly Entry[], query: string): Found[] {
  const wanted = foldText(query);
  if (wanted === '') return entries.filter(({ found }) => found.kind === 'page').map(({ found }) => found);
  const parts = wanted.split(' ').filter((part) => part.length > 1);
  const scored = entries.flatMap(({ found, names, words }, index) => {
    const name = Math.max(...names.map((it) => sits(it, wanted)));
    const word = Math.max(0, ...words.map((it) => sits(it, wanted)));
    const each = parts.length > 1 && parts.every((part) => [...names, ...words].some((it) => sits(it, part) > 0));
    const score = name > 0 ? 3 + name : word > 0 ? word : each ? 0.5 : 0;
    return score > 0 ? [{ found, score, index }] : [];
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ found }) => found);
}

// ─── People ─────────────────────────────────────────────────────────────────

/** The API looks among the names from this many letters. */
const NAME_LETTERS = 3;
/** Only letters are asked while they are typed: a number is somebody's phone or an order, and each such look is counted and written down. */
const isName = (query: string) => query.length >= NAME_LETTERS && !/\p{N}/u.test(query) && /\p{L}/u.test(query);
const PEOPLE_SHOWN = 5;
const TYPING_MS = 250;

/** The people whose name holds the query, a moment after the typing stops. */
export function usePeople(query: string, enabled: boolean): FoundUser[] {
  const [settled, setSettled] = useState('');
  const typed = query.trim();
  useEffect(() => {
    const timer = setTimeout(() => setSettled(typed), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const asked = enabled && isName(settled);
  const people = useQuery({
    queryKey: ['users', 'by-name', settled],
    enabled: asked,
    retry: false,
    queryFn: ({ signal }) => apiRequest<AdminUserSearchResult>('/v1/admin/users/search', { method: 'POST', body: { q: settled }, signal }),
  });
  return asked && settled === typed ? (people.data?.items.slice(0, PEOPLE_SHOWN) ?? []) : [];
}
