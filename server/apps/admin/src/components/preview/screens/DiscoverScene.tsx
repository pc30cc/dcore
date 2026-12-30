import { ownValue, shownParts, type ControlId, type ControlValues, type OrderValue } from '@app/shared';
import { useContext, type CSSProperties, type ReactNode } from 'react';
import first from '@/assets/preview/person.webp';
import second from '@/assets/preview/person-2.webp';
import third from '@/assets/preview/person-3.webp';
import fourth from '@/assets/preview/person-4.webp';
import { middleOf } from '../buttons';
import type { GlyphName } from '../glyphs';
import type { LookName } from '../look';
import { deckOver, LookedContext, type Looked } from '../looked';
import { Flow, Glyph, Shot, Spot, Verified, Words } from '../pieces';
import { TabBar } from '../TabBar';
import { app, digits, said, sample } from '../words';

const GLASS = { background: 'rgb(16 14 22 / .4)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .28)', backdropFilter: 'blur(12px) saturate(1.2)', WebkitBackdropFilter: 'blur(12px) saturate(1.2)' } as const;
const PHOTOS = [first, second, third, fourth] as const;

type NamePart = 'online' | 'job' | 'place';
type PhotoWords = 'facts' | 'about' | 'answers' | 'interests';

const order = <T extends string>(values: ControlValues, id: ControlId) => shownParts((values[id] ?? ownValue(id)) as OrderValue) as T[];

/**
 * Discover: one person over the whole screen, the ways to look around above
 * and the answers under the name. Every photo says one thing more of the
 * person, in the panel's order: the photo shown is the one that says what is
 * being looked at.
 */
export function DiscoverScene({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext);
  const line = order<NamePart>(values, 'discover.card_line');
  const words = order<PhotoWords>(values, 'discover.card_facts');
  const chips = Number(values['discover.card_chips'] ?? ownValue('discover.card_chips'));
  const at = photoOf(looked, words);
  if (deckOver(looked)) return <DeckEnd values={values} look={look} />;
  return (
    <>
      <div key={at} className="absolute inset-0 animate-in duration-240 fade-in-0">
        <Shot src={PHOTOS[at] ?? first} at="50% 20%" />
      </div>
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-40" style={{ background: 'var(--l-photoscrimtop)' }} />
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[56%]" style={{ background: 'var(--l-photoscrimbottom)' }} />
      <span aria-hidden="true" className="absolute inset-x-3 top-9.5 flex gap-1">
        {PHOTOS.map((photo, i) => (
          <span key={photo} className="h-1 flex-1 rounded-full" style={{ background: i <= at ? '#fff' : 'rgb(255 255 255 / .4)' }} />
        ))}
      </span>
      <Header rewind={values['discover.rewind'] !== false} boost={values['discover.boost'] !== false} />
      <div className="absolute inset-x-5 bottom-[106px] text-white">
        <span className="flex items-center gap-2">
          <span className="text-[30px] leading-[44px] font-bold" style={{ textShadow: 'var(--l-phototextshadow)' }}>
            {`${sample.her}، `}
            <span className="font-normal">{digits(sample.herAge)}</span>
          </span>
          <Verified look={look} size={23} />
        </span>
        <NameLine parts={line} />
        <Told part={words[at]} chips={chips} />
        <PersonButtons values={values} className="mt-4" />
      </div>
      <TabBar values={values} look={look} at="discover" overPhoto />
    </>
  );
}

/** The photo that says what is being looked at; the first one otherwise. */
function photoOf(looked: Looked | null, words: readonly PhotoWords[]): number {
  const part = looked?.id === 'discover.card_facts' ? looked.part : looked?.id === 'discover.card_chips' ? 'facts' : undefined;
  return Math.max(0, words.indexOf(part as PhotoWords));
}

/**
 * Everybody near has been seen: what else there is to do, and under it, while
 * the panel wants it, the quiet line that leads to the invitation.
 */
function DeckEnd({ values, look }: { values: ControlValues; look: LookName }) {
  return (
    <>
      <Shot src={first} at="50% 20%" className="absolute inset-0 opacity-55" />
      <span aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(color-mix(in srgb, var(--l-bg) 70%, transparent), transparent 24%, transparent 34%, var(--l-bg) 68%)' }} />
      <Header rewind={values['discover.rewind'] !== false} boost={values['discover.boost'] !== false} plain />
      <div className="absolute inset-x-5 bottom-[106px] grid justify-items-center gap-1 text-center">
        <span className="mb-4 grid size-20 place-items-center overflow-hidden rounded-full" style={{ boxShadow: '0 0 0 3px var(--l-primary), 0 0 0 18px color-mix(in srgb, var(--l-primary) 14%, transparent)' }}>
          <Shot src={second} at="50% 16%" />
        </span>
        <Words role="h2">{app.deck_exhausted_title}</Words>
        <Words role="bodysm" ink="text2">
          {app.deck_exhausted_body}
        </Words>
        <span className="mt-4 grid h-12 place-items-center rounded-full px-6" style={{ background: 'var(--l-primaryfill)', color: 'var(--l-onprimary)' }}>
          <Words role="label" ink="inherit">
            {app.deck_widen_active}
          </Words>
        </span>
        <span className="mt-3 flex gap-2">
          {[app.deck_check_again, app.deck_explore].map((it) => (
            <span key={it} className="grid h-10 place-items-center rounded-full px-4" style={{ background: 'var(--l-actfill)', color: 'var(--l-primary)', boxShadow: 'inset 0 0 0 1px var(--l-actline)' }}>
              <Words role="labelsm" ink="inherit">
                {it}
              </Words>
            </span>
          ))}
        </span>
        <Flow className="relative mt-1 min-h-12">
          {values['invite.deck_line'] !== false && (
            <div data-flow="invite">
              <Spot id="invite.deck_line" round={24} reach={1} className="flex h-12 items-center gap-2 px-3">
                <Glyph name="ticket" size={20} style={{ color: 'var(--l-primary)' }} />
                <Words role="bodysm" ink="text2">
                  {app.invite_early}
                </Words>
              </Spot>
            </div>
          )}
        </Flow>
      </div>
      <TabBar values={values} look={look} at="discover" />
    </>
  );
}

/** The way back and the boost, the switch to Explore, the people and the filters, each group on one piece of glass; on a `plain` page without any. */
function Header({ rewind, boost, plain = false }: { rewind: boolean; boost: boolean; plain?: boolean }) {
  if (plain) {
    return (
      <div className="absolute inset-x-3.5 top-13 grid grid-cols-[1fr_auto_1fr] items-center" style={{ color: 'var(--l-text)' }}>
        <Flow className="relative flex h-10 w-max items-center">
          {rewind && <Way id="discover.rewind" glyph="rewind" />}
          {boost && <Way id="discover.boost" glyph="bolt" />}
        </Flow>
        <span className="flex h-10 items-center rounded-full p-1" style={{ background: 'var(--l-surface2)' }}>
          <span className="grid h-full place-items-center rounded-full px-3 text-[13px] font-bold" style={{ background: 'var(--l-surface1)' }}>
            {app.discover_for_you}
          </span>
          <span className="px-3 text-[13px] font-bold" style={{ color: 'var(--l-text2)' }}>
            {app.tab_explore}
          </span>
        </span>
        <span className="flex h-10 items-center gap-5.5 justify-self-end px-3.5">
          <Glyph name="people" size={21} />
          <Glyph name="tune" size={21} />
        </span>
      </div>
    );
  }
  return (
    <div className="absolute inset-x-3.5 top-13 grid grid-cols-[1fr_auto_1fr] items-center text-white">
      {rewind || boost ? (
        <Flow className="relative flex h-10 w-max items-center rounded-full" style={GLASS}>
          {rewind && <Way id="discover.rewind" glyph="rewind" />}
          {boost && <Way id="discover.boost" glyph="bolt" />}
        </Flow>
      ) : (
        <span />
      )}
      <span className="flex h-10 items-center rounded-full p-1" style={GLASS}>
        <span className="grid h-full place-items-center rounded-full bg-white px-3 text-[13px] font-bold text-[#17131F]">{app.discover_for_you}</span>
        <span className="px-3 text-[13px] font-bold">{app.tab_explore}</span>
      </span>
      <span className="flex h-10 items-center gap-5.5 justify-self-end rounded-full px-3.5" style={GLASS}>
        <Glyph name="people" size={21} />
        <Glyph name="tune" size={21} />
      </span>
    </div>
  );
}

function Way({ id, glyph }: { id: 'discover.rewind' | 'discover.boost'; glyph: GlyphName }) {
  return (
    <div data-flow={id}>
      <Spot id={id} round={20} reach={1} className="grid h-10 w-11.5 place-items-center rounded-full">
        <Glyph name={glyph} size={21} />
      </Spot>
    </div>
  );
}

/** Under the name: whether they are here, what they do and where they live, a dot between each two. */
function NameLine({ parts }: { parts: readonly NamePart[] }) {
  const drawn: Readonly<Record<NamePart, ReactNode>> = {
    online: (
      <span className="flex items-center gap-1.5 font-bold">
        <span className="size-2.5 rounded-full bg-[#38D07E]" />
        {app.chat_online}
      </span>
    ),
    job: sample.herJob,
    place: sample.herPlace,
  };
  return (
    <Flow className="relative flex w-max items-center text-[14px] leading-[22px]" style={{ textShadow: 'var(--l-phototextshadow)' }}>
      {parts.map((part, i) => (
        <div key={part} data-flow={part} className="flex items-center">
          {i > 0 && <span aria-hidden="true" className="mx-2 size-[3px] rounded-full bg-white/80" />}
          <Spot id="discover.card_line" part={part} round={9} reach={3}>
            {drawn[part]}
          </Spot>
        </div>
      ))}
    </Flow>
  );
}

/** What this photo says of the person. A photo with nothing more to tell keeps no empty room. */
function Told({ part, chips }: { part: PhotoWords | undefined; chips: number }) {
  if (part === undefined) return null;
  return (
    <Spot key={part} id="discover.card_facts" part={part} {...(part === 'facts' && { also: { id: 'discover.card_chips' } })} round={part === 'facts' ? 16 : 10} className="mt-2.5 animate-in duration-240 fade-in-0">
      {told[part](chips)}
    </Spot>
  );
}

const told: Readonly<Record<PhotoWords, (chips: number) => ReactNode>> = {
  facts: (chips) => {
    // By what says most, in the order they stand.
    const shown = [
      { glyph: 'endless', text: app.profile_view_intention_serious, rank: 1 },
      { glyph: 'height', text: said.profile_fact_cm(170), rank: 3 },
      { glyph: 'common', text: said.deck_fact_both(sample.coffee), rank: 2, shared: true },
    ] as const satisfies readonly { glyph: GlyphName; text: string; rank: number; shared?: true }[];
    return (
      <Flow className="relative flex w-max gap-2">
        {shown
          .filter(({ rank }) => rank <= chips)
          .map((it) => (
            <div key={it.glyph} data-flow={it.glyph}>
              <Chip glyph={it.glyph} text={it.text} shared={'shared' in it} />
            </div>
          ))}
      </Flow>
    );
  },
  about: () => <Quote ask={app.profile_view_about}>{sample.about}</Quote>,
  answers: () => <Quote ask={sample.quoteAsk}>{sample.quote}</Quote>,
  interests: () => (
    <span className="grid gap-1.5">
      <Asked>{sample.interestsName}</Asked>
      <span className="flex flex-wrap gap-2">
        {sample.interests.map((it, i) => (
          <Chip key={it} text={it} shared={i === 0} />
        ))}
      </span>
    </span>
  ),
};

function Asked({ children }: { children: ReactNode }) {
  return <span className="block text-[13px] leading-[20px] font-bold text-white/82">{children}</span>;
}

/** Their own words behind a bar in the heart's colours. */
function Quote({ ask, children }: { ask: string; children: ReactNode }) {
  return (
    <span className="relative block ps-3.5">
      <span aria-hidden="true" className="absolute inset-y-[3px] start-0 w-[3px] rounded-full" style={{ background: 'var(--l-likefill)' }} />
      <Asked>{ask}</Asked>
      <span className="block text-[16px] leading-[25px] font-bold">{children}</span>
    </span>
  );
}

function Chip({ glyph, text, shared = false }: { glyph?: GlyphName; text: string; shared?: boolean }) {
  return (
    <span className="flex h-8 items-center gap-1.5 rounded-full px-3 whitespace-nowrap" style={{ background: shared ? 'rgb(111 66 232 / .82)' : 'rgb(255 255 255 / .14)', boxShadow: `inset 0 0 0 1px ${shared ? 'rgb(203 182 255 / .5)' : 'rgb(255 255 255 / .24)'}` }}>
      {glyph && <Glyph name={glyph} size={16} />}
      <Words role="caption" ink="inherit">
        {text}
      </Words>
    </span>
  );
}

/** The app's own measures of these buttons; four of them are a little smaller each. */
const SIDE = { outer: 68, larger: 74, four: 0.88 } as const;

/**
 * What can be done with a person, from left to right in every language: pass,
 * what the panel puts in the middle, like.
 */
export function PersonButtons({ values, className }: { values: ControlValues; className?: string }) {
  const middle = middleOf(values);
  const less = middle.length > 1 ? SIDE.four : 1;
  const outer = Math.round(SIDE.outer * less);
  const inner = Math.round((values['discover.big_middle'] === false ? SIDE.outer : SIDE.larger) * less);
  return (
    <div dir="ltr" className={className}>
      <Spot id="discover.buttons" also={{ id: 'discover.big_middle' }} round={40} reach={4}>
        <Flow className="relative flex h-[74px] items-center justify-evenly text-white">
          <Answer flow="pass" glyph="close" side={outer} style={{ ...GLASS, background: 'rgb(16 14 22 / .46)' }} />
          {middle.map((it) =>
            it === 'message' ? (
              <Answer key={it} flow={it} glyph="messageSolid" side={inner} style={{ background: 'color-mix(in srgb, #8b5cf6 84%, transparent)', boxShadow: RIM }} />
            ) : (
              <Answer key={it} flow={it} glyph="star" side={inner} style={{ ...GLASS, background: 'rgb(16 14 22 / .56)', color: '#FFD166' }} />
            ),
          )}
          <Answer flow="like" glyph="heart" side={outer} style={{ background: 'var(--l-likefill)', boxShadow: RIM }} />
        </Flow>
      </Spot>
    </div>
  );
}

const RIM = 'inset 0 0 0 1px rgb(255 255 255 / .5)';

function Answer({ flow, glyph, side, style }: { flow: string; glyph: GlyphName; side: number; style: CSSProperties }) {
  return (
    <div data-flow={flow} className="grid shrink-0 place-items-center rounded-full transition-[width,height] duration-320 ease-standard" style={{ width: side, height: side, ...style }}>
      <Glyph name={glyph} size={Math.round(side * 0.44)} />
    </div>
  );
}
