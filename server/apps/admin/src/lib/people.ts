import type { AdminLabels, AdminMoney, AdminPeopleCities, AdminPeopleFilter, AdminPerson, AdminUserFilter, AdminUserSearchResult, Locale } from '@app/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { asciiDigits, formatNumber, languageName, localized } from './format';
import { RIALS } from './money';
import type { Page } from './queries';
import { formatMoney } from './stats';
import { isUserFilter } from './users';

/**
 * The list of people: what it is narrowed to, as its address says it. A
 * city by its number, a part by `1`; never a name or a phone. The same
 * words of an address ask the server for the page.
 */

export type PeopleView = AdminPeopleFilter & { filter?: AdminUserFilter };

/** The parts that are there or not, each a chip of its own. */
export const peopleParts = ['new', 'plan', 'unliked', 'complaint'] as const;
export type PeoplePart = (typeof peopleParts)[number];

const GENDERS: readonly NonNullable<AdminPeopleFilter['gender']>[] = ['woman', 'man', 'nonbinary'];

/** What an address asks for; what it cannot mean is left out. */
export function peopleViewOf(params: URLSearchParams): PeopleView {
  const view: PeopleView = {};
  const city = params.get('city');
  if (city !== null && /^[1-9]\d{0,8}$/.test(city)) view.city = Number(city);
  const gender = GENDERS.find((it) => it === params.get('gender'));
  if (gender) view.gender = gender;
  for (const part of peopleParts) if (params.get(part) === '1') view[part] = true;
  const filter = params.get('filter');
  if (isUserFilter(filter)) view.filter = filter;
  return view;
}

/** The view as an address carries it, always in one order. */
export function peopleQuery(view: PeopleView): Record<string, string> {
  return {
    ...(view.city === undefined ? {} : { city: String(view.city) }),
    ...(view.gender === undefined ? {} : { gender: view.gender }),
    ...Object.fromEntries(peopleParts.filter((part) => view[part]).map((part) => [part, '1'])),
    ...(view.filter === undefined ? {} : { filter: view.filter }),
  };
}

export const isEverybody = (view: PeopleView): boolean => Object.keys(peopleQuery(view)).length === 0;

const PAGE = 20;

function listPath(query: string, cursor: string | null): string {
  const asked = new URLSearchParams(query);
  asked.set('limit', String(PAGE));
  if (cursor) asked.set('cursor', cursor);
  return `/v1/admin/users?${asked.toString()}`;
}

/** The people of a view, the newest first, a page at a time. Under the lists' key: a write to anybody reads them again. */
export function usePeopleList(view: PeopleView) {
  const query = new URLSearchParams(peopleQuery(view)).toString();
  return useInfiniteQuery({
    queryKey: ['users', 'list', query],
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<AdminPerson>) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<Page<AdminPerson>>(listPath(query, pageParam), { signal }),
  });
}

/** Somebody a search found, and by what. */
export type FoundPerson = AdminUserSearchResult['items'][number];
/** What a search looks for: a person, or everybody who used one handset. */
export type SearchBy = 'person' | 'device';

/** A number this long is the id of a handset (a person's own page lists theirs), or else a store's order. */
const LONG_NUMBER = /^\d{17,19}$/;

/**
 * Looks somebody up by what was typed: a name, a phone, an order. The text
 * goes in the body, never in an address: it may be a phone number. A long
 * number is first taken for a handset's id by a role that sees those
 * (`handsets`), and as anything else when no handset has it.
 */
export async function searchPeople(typed: string, by: SearchBy, handsets: boolean): Promise<FoundPerson[]> {
  // Numbers typed on a Persian keyboard count too.
  const q = asciiDigits(typed.trim());
  const ask = async (body: { q: string; by?: 'device' }) => (await apiRequest<AdminUserSearchResult>('/v1/admin/users/search', { method: 'POST', body })).items;
  if (by === 'device') return ask({ q, by });
  if (handsets && LONG_NUMBER.test(q)) {
    const found = await ask({ q, by: 'device' });
    if (found.length > 0) return found;
  }
  return ask({ q });
}

/** The cities people live in, the fullest first. */
export function usePeopleCities(enabled: boolean) {
  return useQuery({
    queryKey: ['peopleCities'],
    enabled,
    staleTime: 600_000,
    queryFn: ({ signal }) => apiRequest<AdminPeopleCities>('/v1/admin/users/cities', { signal }),
  });
}

/** What is chosen, in the words of its chips («تهران»، «زن»، «تازه‌های این هفته»). */
export function viewWords(view: PeopleView, cityName: string | null, t: Translate): string[] {
  return [
    ...(view.city === undefined ? [] : [cityName ?? t('users.chip.city')]),
    ...(view.gender === undefined ? [] : [t(genderPlural[view.gender])]),
    ...peopleParts.filter((part) => view[part]).map((part) => t(partWord[part])),
    ...(view.filter === undefined ? [] : [t(`users.filter.${view.filter}` as MessageKey)]),
  ];
}

export const genderPlural: Readonly<Record<NonNullable<AdminPeopleFilter['gender']>, MessageKey>> = {
  woman: 'users.chip.women',
  man: 'users.chip.men',
  nonbinary: 'gender.nonbinary',
};

export const partWord: Readonly<Record<PeoplePart, MessageKey>> = {
  new: 'users.chip.new',
  plan: 'users.chip.plan',
  unliked: 'users.chip.unliked',
  complaint: 'users.chip.complaint',
};

/** A plan by its own name in the panel's language. */
export function planName(plan: { key: string; names?: AdminLabels | undefined }, locale: Locale): string {
  return localized(plan.names, locale, plan.key);
}

/** A city by its name in the panel's language; null when none is known. */
export function cityName(city: AdminLabels | null | undefined, locale: Locale): string | null {
  return city ? localized(city, locale, '') || null : null;
}

/** The language of a person or of their phone by its name alone: a phone adds a country to it (`fa-IR`), which says nothing of them. */
export function spokenLanguage(tag: string, locale: Locale): string {
  return languageName(tag.split('-')[0] ?? tag, locale);
}

/** What is said of a person under their name: how old, woman or man. */
export function personFacts(person: Pick<AdminPerson, 'age' | 'gender'>, t: Translate): string[] {
  return [...(person.age ? [t('user.age', { age: person.age })] : []), ...(person.gender ? [t(`gender.${person.gender}` as MessageKey)] : [])];
}

const MICROS = 1_000_000n;

/** What somebody paid, every digit of it: Iran's in toman, as a price is said there; any other money by its own sign. */
export function paidText({ micros, currency }: Pick<AdminMoney, 'micros' | 'currency'>, t: Translate, locale: Locale): string {
  if (currency !== 'IRR') return formatMoney(micros, currency, locale);
  return `${formatNumber(Number(BigInt(micros) / (MICROS * BigInt(RIALS))), locale)}\u00a0${t('money.toman')}`;
}

/** What one purchase brought in; null where it was free or all of it went back, which its state says better than a nought. */
export function keptText(paid: AdminMoney | null | undefined, t: Translate, locale: Locale): string | null {
  return paid && paid.micros !== '0' ? paidText(paid, t, locale) : null;
}
