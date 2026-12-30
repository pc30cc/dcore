import { ownValue, shownParts, type ControlValues, type OrderValue } from '@app/shared';
import { useContext, type CSSProperties } from 'react';
import type { GlyphName } from '../glyphs';
import { auroraStyle, type LookName } from '../look';
import { LookedContext } from '../looked';
import { Flow, Glyph, Spot, Words } from '../pieces';
import { app, said, sample } from '../words';

const plans = ['plus', 'premium'] as const;
type Plan = (typeof plans)[number];

/** The most lines of a plan the app writes. */
const MOST = 4;

/** What the two plans give, as the app says it: the first plan's lines, and those the second one adds to them or raises. A line neither has here is open to everybody. */
const benefits: Readonly<Record<string, { glyph: GlyphName } & Partial<Record<Plan, string>>>> = {
  see_likes: { glyph: 'heart', plus: app.paywall_benefit_see_likes },
  unlimited_likes: { glyph: 'endless', premium: app.paywall_benefit_unlimited_likes },
  messages: { glyph: 'messageSolid', plus: said.paywall_benefit_messages_daily(10), premium: app.paywall_benefit_messages },
  superlikes: { glyph: 'star', plus: said.paywall_benefit_superlikes(5), premium: app.paywall_benefit_unlimited_superlikes },
  rewind: { glyph: 'rewind', plus: app.paywall_benefit_rewind },
  boosts: { glyph: 'bolt', plus: said.paywall_benefit_boosts(1), premium: said.paywall_benefit_boosts(4) },
  priority: { glyph: 'first', premium: app.paywall_benefit_priority },
  read_receipts: { glyph: 'checkDouble', plus: app.paywall_benefit_read_receipts },
  incognito: { glyph: 'unseen', plus: app.paywall_benefit_incognito },
  filters: { glyph: 'tune', plus: app.paywall_benefit_filters },
  travel: { glyph: 'globe', premium: app.paywall_benefit_travel },
  profile_views: { glyph: 'eye', plus: app.paywall_benefit_profile_views },
  second_look: { glyph: 'rotate', plus: app.paywall_benefit_second_look },
};

interface Metal {
  light: string;
  mid: string;
  deep: string;
  mark: string;
}

/** How a plan is painted, by its place among those on sale. */
const looks: Readonly<Record<Plan, { glyph: GlyphName; metal: Metal; tab: string; ink: string; tint: string }>> = {
  plus: { glyph: 'spark', metal: { light: '#FFC2DA', mid: '#F2578F', deep: '#A81B62', mark: '#fff' }, tab: 'linear-gradient(100deg, #D62E7D, #A5186A)', ink: '#fff', tint: 'rose' },
  premium: { glyph: 'crownSolid', metal: { light: '#FFF0BD', mid: '#F7BE4B', deep: '#C9780F', mark: '#5B2B00' }, tab: 'linear-gradient(100deg, #FFE092, #F5B53C)', ink: '#442200', tint: 'sand' },
};

/** The plans as they open from Home: the lines of one of them in the panel's order. The one shown is the one that has the line being looked at. */
export function MoneyScene({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext);
  const asked = looked?.id === 'paid.benefits' && looked.part !== undefined ? benefits[looked.part] : undefined;
  const picked: Plan = asked !== undefined && asked.plus === undefined ? 'premium' : 'plus';
  const { metal, glyph, tint } = looks[picked];
  const plan = sample.plans[picked];
  return (
    <div className="absolute inset-0 overflow-hidden text-white" style={auroraStyle(look)}>
      <span className="absolute start-3.5 top-12 grid size-10 place-items-center rounded-full bg-white/18 shadow-[inset_0_0_0_1px_rgb(255_255_255/.4)]">
        <Glyph name="close" size={21} />
      </span>
      <div className="absolute start-6 end-[176px] top-[104px]">
        <Words role="h2" ink="inherit">
          {app.paywall_choose}
        </Words>
        <Words ink="inherit" className="mt-0.5 text-balance text-white/90">
          {app.paywall_choose_line}
        </Words>
      </div>
      <MedalAndGlass key={picked} glyph={glyph} metal={metal} />
      <div className="absolute inset-x-0 top-[214px] bottom-0 grid content-start gap-4 px-5 pt-5" style={{ borderStartStartRadius: 'var(--l-rsheet)', borderStartEndRadius: 'var(--l-rsheet)', background: 'var(--l-surfacesheet)' }}>
        <span className="flex h-13 rounded-full" style={{ background: 'linear-gradient(270deg, var(--l-tintrose), var(--l-tintsand))' }}>
          {plans.map((it) => {
            const on = it === picked;
            return (
              <span key={it} className="m-0.75 flex flex-1 items-center justify-center gap-1.5 rounded-full" style={on ? { background: looks[it].tab, color: looks[it].ink, boxShadow: '0 5px 12px -5px rgb(40 10 60 / .5)' } : { color: `var(--l-tint${looks[it].tint}-ink)` }}>
                <Glyph name={looks[it].glyph} size={18} />
                <Words role="labelsm" ink="inherit" style={{ fontWeight: 700 }}>
                  {sample.plans[it].name}
                </Words>
              </span>
            );
          })}
        </span>
        <Flow className="relative grid h-[190px] content-start gap-2.5">
          {linesOf(picked, values).map((line) => (
            <div key={line.part} data-flow={line.part}>
              <Line {...line} tint={tint} />
            </div>
          ))}
        </Flow>
        <div className="grid grid-flow-col gap-2 [grid-auto-columns:1fr]">
          {plan.months.map((month, i) => (
            <Period key={month.title} picked={i === 1} {...month} />
          ))}
        </div>
        <span className="mt-1 flex h-14 items-center justify-center gap-2 rounded-full text-white" style={{ background: 'var(--l-moneyfill)', boxShadow: '0 16px 28px -14px rgb(110 40 180 / .65)' }}>
          <Glyph name="crown" size={20} />
          <Words role="label" ink="inherit">
            {said.paywall_cta(plan.price)}
          </Words>
        </span>
        <Words role="caption" ink="text3" className="text-center" style={{ font: '400 12px/18px var(--font-ui)' }}>
          {sample.renew}
        </Words>
        <span className="flex justify-center gap-7">
          {[app.paywall_restore, app.paywall_terms, app.paywall_privacy].map((link) => (
            <Words key={link} role="caption" ink="text2">
              {link}
            </Words>
          ))}
        </span>
      </div>
    </div>
  );
}

interface PlanLine {
  part: string;
  glyph: GlyphName;
  text: string;
}

/** What a plan's page says, as the app picks it: the panel's order, only what this plan has, and the first few of it; the dearer one names the other first and says what it adds. */
function linesOf(plan: Plan, values: ControlValues): PlanLine[] {
  const own = ownValue('paid.benefits') as OrderValue;
  const has = (order: OrderValue): PlanLine[] =>
    shownParts(order).flatMap((part) => {
      const text = benefits[part]?.[plan];
      return text === undefined ? [] : [{ part, glyph: benefits[part]!.glyph, text }];
    });
  const said = has((values['paid.benefits'] ?? own) as OrderValue);
  const lines = said.length > 0 ? said : has(own);
  return (plan === 'premium' ? [everything, ...lines] : lines).slice(0, MOST);
}

const everything: PlanLine = { part: 'everything', glyph: 'spark', text: said.paywall_benefit_everything(sample.plans.plus.name) };

function Line({ part, glyph, text, tint }: PlanLine & { tint: string }) {
  const row = (
    <span className="flex items-center gap-3">
      <span className="grid size-9 place-items-center rounded-[12px]" style={{ background: `var(--l-tint${tint})`, color: `var(--l-tint${tint}-ink)` }}>
        <Glyph name={glyph} size={19} />
      </span>
      <Words>{text}</Words>
    </span>
  );
  if (part === everything.part) return row;
  return (
    <Spot id="paid.benefits" part={part} round={16} reach={4} className="w-fit pe-3">
      {row}
    </Spot>
  );
}

function Period({ picked, title, each, off, whole }: { picked: boolean; title: string; each: string; off?: number; whole?: string }) {
  return (
    <span className="relative grid h-[152px] content-start justify-items-center pt-4" style={{ borderRadius: 'var(--l-rcard)', background: picked ? 'var(--l-primarytint)' : undefined, boxShadow: picked ? 'inset 0 0 0 2px var(--l-primary)' : 'inset 0 0 0 1px var(--l-linestrong)' }}>
      {picked && (
        <span className="absolute -top-2.5 rounded-full px-2.5 text-[11px] leading-[20px] font-bold text-white" style={{ background: 'var(--l-moneyfill)' }}>
          {app.paywall_pick}
        </span>
      )}
      <Words role="labelsm">{title}</Words>
      <Words role="h3" style={{ font: '700 18px/30px var(--font-ui)' }}>
        {each}
      </Words>
      <Words role="caption" ink="text2" style={{ font: '400 11px/17px var(--font-ui)' }}>
        {said.paywall_unit_month}
      </Words>
      {off !== undefined && (
        <span className="mt-1.5 rounded-full px-2 text-[11px] leading-[19px] font-bold" style={{ background: 'var(--l-tagfill)', color: '#fff' }}>
          {said.paywall_save(off)}
        </span>
      )}
      {whole !== undefined && (
        <Words role="caption" ink="text2" className="mt-1" style={{ font: '400 11px/17px var(--font-ui)' }}>
          {`${app.paywall_total} ${whole}`}
        </Words>
      )}
    </span>
  );
}

/** The medal's edge as the app cuts it: a circle with sixteen soft waves. */
const SCALLOP = `polygon(${Array.from({ length: 192 }, (_, i) => {
  const turn = (i / 192) * 2 * Math.PI;
  const reach = 48.9 + 1.1 * Math.cos(turn * 16);
  return `${(50 + Math.cos(turn) * reach).toFixed(2)}% ${(50 + Math.sin(turn) * reach).toFixed(2)}%`;
}).join(',')})`;

/** The glass coins round the medal: where each lies from its middle, and how large. */
const coins: readonly { glyph: GlyphName; x: number; y: number; size: number }[] = [
  { glyph: 'heart', x: -63, y: -15, size: 29 },
  { glyph: 'star', x: 62, y: -25, size: 26 },
  { glyph: 'bolt', x: -51, y: 31, size: 22 },
  { glyph: 'messageSolid', x: 57, y: 25, size: 28 },
];

/** The medal of the plan that is shown, small glass coins round it, as the head of the app's page has it. It turns over with the plan. */
function MedalAndGlass({ glyph, metal: { light, mid, deep, mark } }: { glyph: GlyphName; metal: Metal }) {
  const at = (x: number, y: number, size: number): CSSProperties => ({ left: `calc(50% + ${x - size / 2}px)`, top: `calc(50% + ${y - size / 2}px)`, width: size, height: size });
  return (
    <span aria-hidden="true" className="absolute end-[26px] top-[88px] h-[104px] w-[156px]">
      <span className="absolute rounded-full" style={{ ...at(0, 0, 138), background: `radial-gradient(circle, color-mix(in srgb, ${light} 55%, transparent), color-mix(in srgb, ${mid} 26%, transparent) 38%, transparent 70%)` }} />
      {coins.map((coin) => (
        <span key={coin.glyph} className="absolute grid place-items-center rounded-full bg-white/22 shadow-[inset_0_0_0_1px_rgb(255_255_255/.5)]" style={at(coin.x, coin.y, coin.size)}>
          <Glyph name={coin.glyph} size={coin.size * 0.46} />
        </span>
      ))}
      <span className="absolute grid animate-in place-items-center duration-320 ease-enter fade-in-0 zoom-in-75" style={{ ...at(0, 0, 74), filter: 'drop-shadow(0 6px 8px rgb(20 6 46 / .42))' }}>
        <span className="absolute inset-0" style={{ clipPath: SCALLOP, background: `conic-gradient(from 90deg, ${light}, ${mid}, ${deep}, ${mid}, ${light}, ${mid}, ${deep}, ${mid}, ${light})` }} />
        <span className="absolute inset-[9.5%] rounded-full" style={{ background: `linear-gradient(142deg, ${deep}, ${mid} 50%, ${light})` }} />
        <span className="absolute inset-[12.5%] overflow-hidden rounded-full" style={{ background: `linear-gradient(145deg, ${light}, ${mid} 42%, ${deep})`, boxShadow: 'inset 0 0 0 .6px rgb(255 255 255 / .35)' }}>
          <span className="absolute -inset-x-[5%] -top-[21%] h-[81%] rounded-[50%] bg-linear-to-b from-white/60 to-white/4" />
        </span>
        <Glyph name={glyph} size={30} className="relative" style={{ color: mark }} />
      </span>
    </span>
  );
}
