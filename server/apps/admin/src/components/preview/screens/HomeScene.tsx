import { ownValue, shownParts, type ControlValues, type OrderValue } from '@app/shared';
import { useId, type ReactNode } from 'react';
import person from '@/assets/preview/poster.webp';
import faceA from '@/assets/preview/small-a.webp';
import faceB from '@/assets/preview/small-b.webp';
import faceC from '@/assets/preview/small-c.webp';
import faceD from '@/assets/preview/small-d.webp';
import faceE from '@/assets/preview/small-e.webp';
import faceF from '@/assets/preview/small-f.webp';
import { middleOf, type Middle } from '../buttons';
import type { GlyphName } from '../glyphs';
import { auroraStyle, type LookName } from '../look';
import { Disc, Flow, Glyph, Shot, Spot, Words } from '../pieces';
import { TabBar, type Tab } from '../TabBar';
import { app, digits, said, sample } from '../words';

export type HomePart = 'season' | 'poster' | 'next_step' | 'interests' | 'poem' | 'shelf' | 'store' | 'invite';

/** Home as the phones draw it: its parts in the order the panel gives them, and only those whose own switch is on. */
export function HomeScene({ values, look, tab = 'home' }: { values: ControlValues; look: LookName; tab?: Tab }) {
  const order = shownParts((values['home.parts'] ?? ownValue('home.parts')) as OrderValue).filter((part) => !(part === 'season' && values.seasons === false) && !(part === 'poem' && values['poem.daily'] === false)) as HomePart[];
  return (
    <>
      <div data-scroll="" className="absolute inset-0 overflow-y-auto overscroll-contain pt-13 pb-26 [scrollbar-width:none]" style={{ background: 'var(--l-bg)' }}>
        <div className="flex h-14 items-center justify-between px-5">
          <Words role="h1">{said.home_hello(sample.me)}</Words>
          <Disc glyph="eye" size={42} icon={21} style={{ background: 'var(--l-actfill)', boxShadow: 'inset 0 0 0 1px var(--l-actline)', color: 'var(--l-text)' }} />
        </div>
        <Flow className="relative grid gap-3.5 pt-1">
          {order.map((part) => (
            <div key={part} data-flow={part} className={part === 'shelf' ? undefined : 'px-5'}>
              <PartSpot part={part}>{drawn[part](look, values)}</PartSpot>
            </div>
          ))}
        </Flow>
      </div>
      <TabBar values={values} look={look} at={tab} />
    </>
  );
}

/** A part of Home is a place of the arrangement, and the season and the poem are places of their own switches too. */
function PartSpot({ part, children }: { part: HomePart; children: ReactNode }) {
  const own = part === 'season' ? 'seasons' : part === 'poem' ? 'poem.daily' : null;
  const round = part === 'poster' || part === 'store' ? 26 : 22;
  if (own === null) {
    return (
      <Spot id="home.parts" part={part} round={round}>
        {children}
      </Spot>
    );
  }
  return (
    <Spot id={own} also={{ id: 'home.parts', part }} round={round}>
      {children}
    </Spot>
  );
}

const drawn: Readonly<Record<HomePart, (look: LookName, values: ControlValues) => ReactNode>> = {
  season: () => <SeasonHead />,
  poster: () => <Poster />,
  next_step: (_, values) => <NextStep face={values['profile.face_check'] === true && values['verify.home'] !== false} />,
  interests: () => <Interests />,
  poem: (look) => <Poem look={look} />,
  shelf: () => <Shelf />,
  // Messages are not sold while the button that writes them is hidden.
  store: (look, values) => <Store look={look} middle={middleOf(values)} />,
  invite: () => <Invite />,
};

const SEASON_LIGHTS = ['#2FA36B', '#1C8FA8'] as const;

function SeasonHead() {
  return (
    <div className="grid min-h-37 place-content-center justify-items-center gap-1 overflow-hidden px-6 text-center" style={{ borderRadius: 'var(--l-rcard)', ...auroraStyle('white', SEASON_LIGHTS) }}>
      <span className="block text-white" style={{ font: '500 30px/60px "Poem Nastaliq", var(--font-ui)' }}>
        {sample.season}
      </span>
      <Words ink="inherit" className="text-white/92" style={{ font: '400 14px/24px var(--font-ui)' }}>
        {sample.seasonLine}
      </Words>
    </div>
  );
}

function Poster() {
  return (
    <div className="relative h-[396px] overflow-hidden rounded-[26px]" style={{ background: 'var(--l-photoplaceholder)' }}>
      <Shot src={person} at="50% 20%" />
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/5" style={{ background: 'var(--l-photoscrimbottom)' }} />
      <div className="absolute inset-x-4.5 bottom-4.5">
        <Words role="namephoto" ink="onphoto">{`${sample.me}، ${digits(sample.meAge)}`}</Words>
        <Words ink="onphoto2">{sample.meCity}</Words>
        <div className="mt-3 flex items-center justify-between">
          <span className="flex h-11.5 items-center gap-2 rounded-full bg-white ps-4 pe-5 text-[#17131F]">
            <Glyph name="pencil" size={19} />
            <Words role="bodystrong" ink="inherit">
              {app.me_edit}
            </Words>
          </span>
          <span className="relative grid size-12.5 place-items-center rounded-full" style={{ background: 'var(--l-photochipfill)' }}>
            <svg viewBox="0 0 50 50" className="absolute inset-0 size-full -rotate-90 -scale-y-100" aria-hidden="true">
              <circle cx="25" cy="25" r="21" fill="none" stroke="#fff" strokeOpacity={0.26} strokeWidth={3.4} />
              <circle cx="25" cy="25" r="21" fill="none" stroke="#fff" strokeWidth={3.4} strokeLinecap="round" pathLength={100} strokeDasharray="70 100" />
            </svg>
            <span className="text-[13px] font-bold text-white">{`${digits(70)}٪`}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

/** What would do the profile the most good next; the face check, where Home offers it, with a cross that sends it away. */
function NextStep({ face }: { face: boolean }) {
  if (!face) return <Step glyph="rows" title={app.me_step_fields} line={said.home_step_gain(79)} />;
  return (
    <Spot id="verify.home" also={{ id: 'verify.home_days' }} round={22}>
      <Step glyph="seal" title={app.verify_title} line={app.verify_home_line} closable />
    </Spot>
  );
}

function Step({ glyph, title, line, closable = false }: { glyph: GlyphName; title: string; line: string; closable?: boolean }) {
  return (
    <div className="flex min-h-16 items-center gap-3 px-3" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-tintviolet)', color: 'var(--l-tintviolet-ink)' }}>
      <Disc glyph={glyph} size={42} icon={21} style={{ background: 'var(--l-tintviolet-ink)', color: 'var(--l-tintviolet)' }} />
      <span className="min-w-0 flex-1">
        <Words role="bodystrong">{title}</Words>
        <Words role="caption" ink="text2" style={{ font: '400 12px/19px var(--font-ui)' }}>
          {line}
        </Words>
      </span>
      {closable ? <Glyph name="close" size={18} /> : <Glyph name="chevron" size={20} />}
    </div>
  );
}

function Interests() {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Interest tint="tintrose" glyph="heart" n={12} fresh={3} name={app.home_likes} faces={[faceA, faceC, faceE]} />
      <Interest tint="tintviolet" glyph="eye" n={28} name={app.home_views} faces={[faceF, faceB, faceD]} />
    </div>
  );
}

function Interest({ tint, glyph, n, fresh, name, faces }: { tint: string; glyph: 'heart' | 'eye'; n: number; fresh?: number; name: string; faces: readonly string[] }) {
  return (
    <div className="grid gap-2.5 px-4 pt-4 pb-3.5" style={{ borderRadius: 'var(--l-rcard)', background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }}>
      <span className="flex items-center justify-between">
        <span className="flex">
          {faces.map((face, i) => (
            <span key={face} className="size-9 overflow-hidden rounded-full" style={{ marginInlineStart: i === 0 ? 0 : -12, boxShadow: `0 0 0 2.5px var(--l-${tint})`, zIndex: 3 - i }}>
              <Shot src={face} at="50% 18%" />
            </span>
          ))}
        </span>
        <Glyph name={glyph} size={20} />
      </span>
      <span>
        <span className="flex items-center gap-2">
          <Words role="display" ink="inherit" style={{ font: '700 32px/46px var(--font-ui)' }}>
            {digits(n)}
          </Words>
          {fresh !== undefined && (
            <span className="rounded-full px-2.5 py-0.5 text-[12px] leading-[19px] font-bold" style={{ background: `var(--l-${tint}-ink)`, color: `var(--l-${tint})` }}>
              {said.home_new(fresh)}
            </span>
          )}
        </span>
        <Words role="bodysm" ink="text2">
          {name}
        </Words>
      </span>
    </div>
  );
}

function Poem({ look }: { look: LookName }) {
  return (
    <div className="relative flex min-h-37 items-center overflow-hidden ps-5 pe-37 text-white" style={{ borderRadius: 'var(--l-rcard)', ...auroraStyle(look) }}>
      <Sun />
      <span className="relative grid gap-0.5 py-4">
        <span className="text-[12px] leading-[18px] font-bold" style={{ color: '#FFE2A0' }}>
          {app.poem_title}
        </span>
        <Words role="h2" ink="inherit">
          {app.poem_card_title}
        </Words>
        <Words role="bodysm" ink="inherit" className="text-white/86">
          {app.poem_card_body}
        </Words>
        <span className="mt-1 flex items-center gap-1 text-[14px] leading-[22px] font-medium">
          {app.poem_card_open}
          <Glyph name="chevron" size={17} />
        </span>
      </span>
    </div>
  );
}

/** The gold sun of the day's poem, half out of the card's far edge. */
function Sun() {
  const gold = useId();
  const paint = `url(#${gold})`;
  const petals = Array.from({ length: 16 }, (_, i) => i * 22.5);
  return (
    <span aria-hidden="true" className="absolute end-[-58px] top-1/2 size-58 -translate-y-[44%]" style={{ background: 'radial-gradient(circle, rgb(255 217 138 / .5), rgb(245 166 35 / .14) 52%, transparent 70%)' }}>
      <svg viewBox="-100 -100 200 200" data-drifts="" className="size-full animate-[phone-turn_60s_linear_infinite]">
        <defs>
          <linearGradient id={gold} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#FFF0C4" />
            <stop offset=".5" stopColor="#F3C25B" />
            <stop offset="1" stopColor="#C8862B" />
          </linearGradient>
        </defs>
        {petals.map((turn) => (
          <g key={turn} transform={`rotate(${turn})`}>
            <path d="M0-40C9-52 11-64 0-80C-11-64-9-52 0-40z" fill={paint} fillOpacity={0.5} stroke={paint} strokeWidth={1.6} />
            <path d="M0-22C8-32 9-42 0-52C-9-42-8-32 0-22z" fill={paint} fillOpacity={0.86} transform="rotate(11.25)" />
            <path d="M0-86v-8" stroke={paint} strokeWidth={1.6} strokeLinecap="round" />
          </g>
        ))}
        <circle r={24} fill="#3B1D78" fillOpacity={0.5} />
        <path d="M0-23l7 16 16 7-16 7-7 16-7-16-16-7 16-7z" fill={paint} />
        <circle r={7} fill="#3B1D78" />
      </svg>
    </span>
  );
}

function Shelf() {
  const faces = [faceC, faceE, faceB, faceD];
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between px-5">
        <Words role="h2">{sample.shelf}</Words>
        <Words role="labelsm" ink="primary">
          {app.home_all}
        </Words>
      </div>
      <div className="flex gap-3 overflow-hidden ps-5">
        {faces.map((face, i) => (
          <span key={face} className="relative h-43 w-31 shrink-0 overflow-hidden rounded-[20px]">
            <Shot src={face} at="50% 30%" />
            <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/5" style={{ background: 'var(--l-photoscrimbottom)' }} />
            <Words role="bodystrong" ink="onphoto" className="absolute inset-x-3 bottom-2">
              {sample.shelfPeople[i]}
            </Words>
          </span>
        ))}
      </div>
    </div>
  );
}

function Store({ look, middle }: { look: LookName; middle: readonly Middle[] }) {
  const counters = [
    ...(middle.includes('message') ? [{ tint: 'tintsky', glyph: 'message', n: digits(1), name: app.me_store_messages } as const] : []),
    { tint: 'tintmint', glyph: 'bolt', n: '+', name: app.ui_boost },
    { tint: 'tintsand', glyph: 'star', n: digits(2), name: app.deck_action_superlike },
  ] as const;
  return (
    <div className="grid gap-3">
      <div className="relative grid min-h-40 content-center justify-items-start gap-3.5 overflow-hidden p-5 text-white" style={{ borderRadius: 24, ...auroraStyle(look) }}>
        <Glyph name="crown" size={112} className="absolute end-[-22px] bottom-[-24px] rotate-[14deg] opacity-20" />
        <Words role="h2" ink="inherit" className="relative max-w-60 text-balance">
          {app.home_plan_offer}
        </Words>
        <span className="relative flex h-11.5 items-center gap-2 rounded-full bg-white ps-4 pe-5 text-[#17131F]">
          <Glyph name="crown" size={19} />
          <Words role="bodystrong" ink="inherit">
            {app.me_store_see}
          </Words>
        </span>
      </div>
      <div className="grid auto-cols-fr grid-flow-col gap-3">
        {counters.map(({ tint, glyph, n, name }) => (
          <div key={tint} className="grid h-27.5 content-center justify-items-center gap-1" style={{ borderRadius: 'var(--l-rcard)', background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }}>
            <Glyph name={glyph} size={20} />
            <Words role="number" ink="inherit">
              {n}
            </Words>
            <Words role="caption" ink="text2">
              {name}
            </Words>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A ticket on its side, with a notch above and below where its stub tears off. */
function Invite() {
  const notch = (y: string) => `radial-gradient(circle at 92px ${y}, transparent 8px, #000 8.5px)`;
  return (
    <div
      className="relative flex min-h-24 items-center ps-5 pe-27"
      style={{ borderRadius: 'var(--l-rcard)', background: 'linear-gradient(255deg, var(--l-tintviolet), var(--l-tintrose))', maskImage: `${notch('0')}, ${notch('100%')}`, maskComposite: 'intersect', WebkitMaskImage: `${notch('0')}, ${notch('100%')}`, WebkitMaskComposite: 'source-in' }}
    >
      <span className="grid gap-0.5">
        <Words role="h3">{app.invite_row}</Words>
        <Words role="bodysm" ink="text2">
          {app.invite_row_line}
        </Words>
      </span>
      <span aria-hidden="true" className="absolute inset-y-3 start-[calc(100%-93.5px)] w-[3px]" style={{ background: 'radial-gradient(circle, var(--l-tintrose-ink) 1.3px, transparent 1.6px) 0 0 / 3px 8px', opacity: 0.5 }} />
      <span aria-hidden="true" className="absolute end-5 grid size-[54px] -rotate-12 place-items-center rounded-full border-[2.4px] border-dotted" style={{ borderColor: 'var(--l-tintrose-ink)', color: 'var(--l-tintrose-ink)' }}>
        <Glyph name="heart" size={26} />
      </span>
    </div>
  );
}
