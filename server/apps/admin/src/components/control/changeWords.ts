import { controlOf, isBrakeId, ownValue, type AdminChange, type AdminChangePart, type BrakeId, type ControlId, type ControlValue, type Locale } from '@app/shared';
import { History, SlidersVertical, type LucideIcon } from 'lucide-react';
import type { Translate } from '@/i18n/translate';
import { listOf } from '@/lib/format';
import { momentText } from '@/lib/moments';
import { sections, type Section } from '@/lib/sections';
import { controlIcons } from './icons';
import { controlTitle, screenName, valueText } from './words';

/**
 * A change of the app as one sentence a person understands («سه کنترل در
 * «کشف» عوض شد»), and what each of its parts was and became in the control's
 * own words. The page of the changes and the first page say them alike.
 */

/** The page a setting that is no control is changed on, by its key or how the key begins; the others are on that of the other settings. */
const PAGES: readonly (readonly [key: string, path: string])[] = [
  ['deck.quick_pass_ms', 'app/config'],
  ['deck.', 'growth/deck'],
  ['social.', 'growth/social'],
  ['referral.', 'growth/referrals'],
  ['campaigns.', 'growth/campaigns'],
  ['support.', 'support/settings'],
  ['providers.', 'app/providers'],
  ['auth.sms_routing', 'app/providers'],
  ['ui.templates', 'app/appearance'],
  ['brand', 'app/brand'],
  ['photos.rules', 'moderation/photos'],
  ['explore.tabs', 'content/explore'],
  ['explore.collections', 'content/collections'],
  ['profile.opener', 'content/prompts'],
  ['profile.video', 'content/fields'],
];
const KIND_PAGE = { plans: 'revenue/plans', products: 'revenue/products', texts: 'content/i18n' } as const;

/** Where to read more about a change that is not of controls: its page. */
export function changePage({ kind, setting }: AdminChange): Section | undefined {
  if (kind === 'controls') return undefined;
  const path = kind === 'setting' ? (PAGES.find(([key]) => setting?.startsWith(key))?.[1] ?? 'app/config') : KIND_PAGE[kind];
  return sections.find((section) => section.path === path);
}

export function changeIcon(change: AdminChange): LucideIcon {
  if (change.kind !== 'controls') return changePage(change)?.icon ?? History;
  return change.parts.length === 1 ? controlIcons[change.parts[0]!.id] : SlidersVertical;
}

const isShut = (id: BrakeId, stored: ControlValue | null) => stored !== null && stored !== ownValue(id);

/** Whether a part closed something, opened it, or only moved the moment it opens; null: it is no brake. */
function brakeMove({ id, before, after }: AdminChangePart): 'closed' | 'opened' | 'end' | null {
  if (!isBrakeId(id)) return null;
  if (!isShut(id, after)) return 'opened';
  return isShut(id, before) ? 'end' : 'closed';
}

/** It closed something: the one kind of change that is red in the list. */
export const isClosing = (change: AdminChange) => change.parts.length > 0 && change.parts.every((part) => brakeMove(part) === 'closed');

/** What happened, in one sentence. */
export function changeSentence(t: Translate, locale: Locale, change: AdminChange): string {
  const { kind, parts, admin, count = 1 } = change;
  if (kind !== 'controls') {
    const section = changePage(change);
    const page = section ? t(section.label) : (change.setting ?? '');
    return count > 1 ? t('changes.say.times', { page, n: count }) : t('changes.say.setting', { page });
  }
  const name = listOf(
    parts.map((part) => controlTitle(t, part.id)),
    locale,
  );
  const few = parts.length <= 2;
  if (change.mended) return t('changes.say.mended', { name });
  if (change.undoes) return few ? t('changes.say.back', { name }) : t('changes.say.back.some', { n: parts.length });
  const moves = new Set(parts.map(brakeMove));
  const [move] = moves;
  if (admin === null) return t(moves.size === 1 && move === 'opened' ? 'changes.say.self.opened' : 'changes.say.self.back', { name });
  if (few && moves.size === 1 && move) return t(`changes.say.${move}`, { name });
  const [only] = parts;
  if (parts.length === 1 && only) {
    return controlOf(only.id).kind === 'switch' ? t((only.after ?? ownValue(only.id)) === true ? 'changes.say.on' : 'changes.say.off', { name }) : t('changes.say.one', { name });
  }
  const places = [...new Set(parts.map((part) => controlOf(part.id).screen))].map((screen) => screenName(t, screen));
  return places.length === 1 ? t('changes.say.some', { n: parts.length, place: places[0]! }) : t('changes.say.places', { n: parts.length, places: listOf(places, locale) });
}

/** A value of a control as it stood («بسته تا فردا ساعت ۹:۰۰», «۱۴ روز»). */
export function stoodAt(t: Translate, locale: Locale, id: ControlId, stored: ControlValue | null, until: string | null | undefined, nowMs: number): string {
  const word = isBrakeId(id) ? t(isShut(id, stored) ? 'changes.state.closed' : 'changes.state.open') : valueText(t, locale, id, stored ?? ownValue(id));
  return until ? t('changes.state.until', { value: word, time: momentText(t, Date.parse(until), nowMs, locale) }) : word;
}

/** Lists, sentences and pictures stand under each other; a switch, a number or a choice fits beside its name. */
export function isLong(id: ControlId): boolean {
  const { kind } = controlOf(id);
  return kind === 'order' || kind === 'sentences' || kind === 'picture';
}
