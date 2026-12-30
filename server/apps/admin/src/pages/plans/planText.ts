import { FREE_PLAN_KEY, type AdminPlan, type Locale, type PlanFlag, type PlanQuota } from '@app/shared';
import {
  CheckCheck,
  ChevronsUp,
  Crown,
  Eye,
  Footprints,
  Gem,
  Gift,
  Heart,
  History,
  Image,
  ImagePlay,
  MessageCircle,
  Mic,
  Phone,
  Plane,
  SlidersHorizontal,
  Sparkles,
  Star,
  Undo2,
  UserRound,
  VenetianMask,
  Video,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { formatNumber } from '@/lib/format';
import { plansSideBySide, UNLIMITED, waitsFor, type PlanField, type PlanValue } from '@/lib/plans';

/** What a plan gives, under the names the app says it by, each with its picture. */

/** A thing a plan gives: a number of something, or something it opens. */
export type PlanGive = `quota.${PlanQuota}` | `flag.${PlanFlag}`;

const gives: Readonly<Record<PlanGive, { title: MessageKey; help: MessageKey; icon: LucideIcon }>> = {
  'quota.daily_likes': { title: 'plan.quota.daily_likes', help: 'plan.quota.daily_likes.help', icon: Heart },
  'quota.weekly_superlikes': { title: 'plan.quota.weekly_superlikes', help: 'plan.quota.weekly_superlikes.help', icon: Star },
  'quota.daily_dm': { title: 'plan.quota.daily_dm', help: 'plan.quota.daily_dm.help', icon: MessageCircle },
  'quota.weekly_dm_gift': { title: 'plan.quota.weekly_dm_gift', help: 'plan.quota.weekly_dm_gift.help', icon: Gift },
  'quota.monthly_boosts': { title: 'plan.quota.monthly_boosts', help: 'plan.quota.monthly_boosts.help', icon: Zap },
  'flag.see_likes': { title: 'plan.flag.see_likes', help: 'plan.flag.see_likes.help', icon: Eye },
  'flag.priority_likes': { title: 'plan.flag.priority_likes', help: 'plan.flag.priority_likes.help', icon: ChevronsUp },
  'flag.second_look': { title: 'plan.flag.second_look', help: 'plan.flag.second_look.help', icon: History },
  'flag.rewind': { title: 'plan.flag.rewind', help: 'plan.flag.rewind.help', icon: Undo2 },
  'flag.advanced_filters': { title: 'plan.flag.advanced_filters', help: 'plan.flag.advanced_filters.help', icon: SlidersHorizontal },
  'flag.travel_mode': { title: 'plan.flag.travel_mode', help: 'plan.flag.travel_mode.help', icon: Plane },
  'flag.incognito': { title: 'plan.flag.incognito', help: 'plan.flag.incognito.help', icon: VenetianMask },
  'flag.profile_views': { title: 'plan.flag.profile_views', help: 'plan.flag.profile_views.help', icon: Footprints },
  'flag.read_receipts': { title: 'plan.flag.read_receipts', help: 'plan.flag.read_receipts.help', icon: CheckCheck },
  'flag.audio_calls': { title: 'plan.flag.audio_calls', help: 'plan.flag.audio_calls.help', icon: Phone },
  'flag.video_calls': { title: 'plan.flag.video_calls', help: 'plan.flag.video_calls.help', icon: Video },
  'flag.chat_photos': { title: 'plan.flag.chat_photos', help: 'plan.flag.chat_photos.help', icon: Image },
  'flag.chat_voice': { title: 'plan.flag.chat_voice', help: 'plan.flag.chat_voice.help', icon: Mic },
  'flag.chat_gifs': { title: 'plan.flag.chat_gifs', help: 'plan.flag.chat_gifs.help', icon: ImagePlay },
};

export const giveText = (give: PlanGive) => gives[give];

export const giveGroups: readonly { title: MessageKey; icon: LucideIcon; gives: readonly PlanGive[] }[] = [
  { title: 'plan.group.amounts', icon: Heart, gives: ['quota.daily_likes', 'quota.weekly_superlikes', 'quota.daily_dm', 'quota.weekly_dm_gift', 'quota.monthly_boosts'] },
  { title: 'plan.group.likes', icon: Eye, gives: ['flag.see_likes', 'flag.priority_likes', 'flag.second_look', 'flag.rewind', 'flag.advanced_filters', 'flag.travel_mode'] },
  { title: 'plan.group.privacy', icon: VenetianMask, gives: ['flag.incognito', 'flag.profile_views', 'flag.read_receipts'] },
  { title: 'plan.group.chat', icon: MessageCircle, gives: ['flag.audio_calls', 'flag.video_calls', 'flag.chat_photos', 'flag.chat_voice', 'flag.chat_gifs'] },
];

const isGive = (field: PlanField): field is PlanGive => field in gives;

const texts: Readonly<Record<Exclude<PlanField, PlanGive>, MessageKey>> = {
  'name.fa': 'plan.name.fa',
  'name.en': 'plan.name.en',
  'name.tr': 'plan.name.tr',
  'about.fa': 'plan.about.fa',
  'about.en': 'plan.about.en',
  'about.tr': 'plan.about.tr',
  first: 'plan.first',
  sale: 'plan.sale',
};

export const fieldTitle = (field: PlanField): MessageKey => (isGive(field) ? gives[field].title : texts[field]);

/** What a plan says of a thing, in a word or a number: «دارد», «نامحدود», «۱۰۰». */
export function valueWords(t: Translate, locale: Locale, field: PlanField, value: PlanValue): string {
  if (typeof value === 'number') return value === UNLIMITED ? t('plan.unlimited') : value === 0 ? t('plan.hasNot') : formatNumber(value, locale);
  if (typeof value === 'boolean') return t(isGive(field) ? (value ? 'plan.has' : 'plan.hasNot') : value ? 'controls.on' : 'controls.off');
  return value.trim() === '' ? t('plan.text.none') : value.trim();
}

// ─── The marks the app draws the plans with ─────────────────────────────────

export interface PlanLook {
  icon: LucideIcon;
  /** The app's own colours for it; none for everybody's plan and one no longer sold. */
  fill?: string;
  ink?: string;
}

const spark: PlanLook = { icon: Sparkles, fill: 'linear-gradient(135deg, #D62E7D, #A5186A)', ink: '#FFFFFF' };
const star: PlanLook = { icon: Star, fill: 'linear-gradient(135deg, #7A4DEE, #5426CE)', ink: '#FFFFFF' };
const crown: PlanLook = { icon: Crown, fill: 'linear-gradient(135deg, #FFE092, #F5B53C)', ink: '#442200' };
const gem: PlanLook = { icon: Gem, fill: 'linear-gradient(135deg, #E6EEFF, #A9C1F7)', ink: '#1B2C6B' };
const bolt: PlanLook = { icon: Zap, fill: 'linear-gradient(135deg, #10804F, #0A6540)', ink: '#FFFFFF' };
/**
 * The app draws the plans by their place among those sold: one alone wears
 * the crown. One that waits to take another's place wears that one's look,
 * and one no longer sold the mark of the plan sold in its place, without the
 * colours, which everybody's plan and one that is off do not have either.
 */
export function planLook(plan: AdminPlan, plans: readonly AdminPlan[]): PlanLook {
  const sold = plansSideBySide(plans).filter((other) => other.key !== FREE_PLAN_KEY && other.active);
  const row = sold.length === 1 ? [crown] : sold.length <= 3 ? [spark, crown, gem] : [spark, star, crown, gem, bolt];
  const of = (key: string): PlanLook | null => {
    const at = sold.findIndex((other) => other.key === key);
    return at < 0 ? null : row[Math.min(at, row.length - 1)]!;
  };
  if (plan.archivedAt !== null) return { icon: plan.replacedBy === null ? Crown : (of(plan.replacedBy)?.icon ?? Crown) };
  return of(waitsFor(plan, plans)?.key ?? plan.key) ?? { icon: plan.key === FREE_PLAN_KEY ? UserRound : Crown };
}
