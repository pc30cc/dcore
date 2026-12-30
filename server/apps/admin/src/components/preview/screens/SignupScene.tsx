import { ownValue, shownParts, type ControlValues, type OrderValue } from '@app/shared';
import { useContext, type ReactNode } from 'react';
import person from '@/assets/preview/poster.webp';
import faceA from '@/assets/preview/small-a.webp';
import faceB from '@/assets/preview/small-b.webp';
import faceC from '@/assets/preview/small-c.webp';
import faceD from '@/assets/preview/small-d.webp';
import { cn } from '@/lib/utils';
import type { GlyphName } from '../glyphs';
import { auroraStyle, type LookName } from '../look';
import { LookedContext } from '../looked';
import { Disc, Glyph, Shot, Spot, Words } from '../pieces';
import { app, digits, said, sample } from '../words';
import { signupPage } from './signupPage';

/** The way in, at the page the panel's attention is on (`signupPage`). */
export function SignupScene({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext);
  const page = signupPage(values, looked);
  if (page === 'welcome') return <Welcome values={values} at={looked?.part} />;
  if (page === 'questions') return <Questions values={values} />;
  if (page === 'hide' || page === 'photos') {
    return (
      <Spot id="hide.signup" round={0} reach={-6} className="absolute inset-0 overflow-hidden px-5" style={{ background: GROUND }}>
        {page === 'hide' ? <Hide /> : <Photos />}
      </Spot>
    );
  }
  const waits = page === 'waits';
  return (
    <Spot id="signup.waitlist" round={0} reach={-6} className="absolute inset-0 overflow-hidden px-5" style={waits ? { background: GROUND } : auroraStyle(look)}>
      {waits ? <Waiting /> : <Ready />}
    </Spot>
  );
}

const GROUND = 'radial-gradient(120% 60% at 50% -6%, color-mix(in srgb, var(--l-primary) 14%, transparent), transparent 60%), var(--l-bg)';

/** The person's own card, a little turned, on the light that goes with every success. */
function Ready() {
  return (
    <div key="ready" className="grid h-full animate-in content-start justify-items-center pt-24 fade-in-0">
      <div className="relative h-[378px] w-[272px] -rotate-4 overflow-hidden rounded-[28px] border-[6px] border-white" style={{ boxShadow: '0 30px 54px -20px rgb(16 4 32 / .6)' }}>
        <Shot src={person} at="50% 22%" />
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/2" style={{ background: 'var(--l-photoscrimbottom)' }} />
        <span className="absolute inset-x-4 bottom-3.5">
          <Words role="h2" ink="onphoto">{`${sample.me}، ${digits(sample.meAge)}`}</Words>
          <Words role="bodysm" ink="onphoto2">
            {sample.meCity}
          </Words>
        </span>
      </div>
      <Words role="display" className="mt-10 text-center" style={{ font: '700 30px/48px var(--font-ui)', color: '#fff' }}>
        {`${said.onboarding_done_title} ${sample.me}!`}
      </Words>
      <Main text={app.onboarding_done_go} light low />
    </div>
  );
}

type Page = 'near' | 'intentions' | 'safe';

const pages: Readonly<Record<Page, { title: string; body: string; scene: () => ReactNode }>> = {
  near: { title: app.intro_near_title, body: app.intro_near_body, scene: () => <Near /> },
  intentions: { title: app.intro_intentions_title, body: app.intro_intentions_body, scene: () => <Intentions /> },
  safe: { title: app.intro_safe_title, body: app.intro_safe_body, scene: () => <Safe /> },
};

/** A first run: the page that is looked [at], or the first one there is, over the two buttons. */
function Welcome({ values, at }: { values: ControlValues; at?: string | undefined }) {
  const shown = shownParts((values['signup.welcome'] ?? ownValue('signup.welcome')) as OrderValue) as Page[];
  const page = shown.find((part) => part === at) ?? shown[0] ?? 'near';
  const { title, body, scene } = pages[page];
  return (
    <div className="absolute inset-0 overflow-hidden px-5" style={{ background: GROUND }}>
      <Spot key={page} id="signup.welcome" part={page} className="mt-14 grid h-[520px] animate-in content-end justify-items-center gap-1 pb-3 duration-320 fade-in-0">
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[372px]" style={{ background: 'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--l-primary) 20%, transparent), transparent 62%)' }}>
          {scene()}
        </div>
        <Words role="h1" className="text-center">
          {title}
        </Words>
        <Words ink="text2" className="text-center">
          {body}
        </Words>
      </Spot>
      <span className="mt-3 flex justify-center gap-1.5">
        {shown.length > 1 &&
          shown.map((part) => <span key={part} className={cn('h-2 rounded-full transition-[width] duration-240', part === page ? 'w-6.5' : 'w-2')} style={{ background: part === page ? 'var(--l-primary)' : 'var(--l-linestrong)' }} />)}
      </span>
      <Main text={app.welcome_sign_up} bottom={134} />
      <span className="absolute inset-x-5 bottom-[74px] flex h-12.5 items-center justify-center rounded-full" style={{ background: 'var(--l-surface1)', boxShadow: 'inset 0 0 0 1px var(--l-linestrong)' }}>
        <Words role="label">{app.welcome_sign_in}</Words>
      </span>
      <Words role="caption" ink="text3" className="absolute inset-x-0 bottom-8 text-center">
        {app.welcome_adults}
      </Words>
    </div>
  );
}

function Yes({ size, className }: { size: number; className: string }) {
  return <Disc glyph="heart" size={size} icon={Math.round(size * 0.48)} className={cn('absolute', className)} style={{ background: 'var(--l-likefill)', color: '#fff', boxShadow: '0 0 0 3px var(--l-bg), 0 14px 26px -10px rgb(214 45 124 / .6)' }} />;
}

/** Three cards, one over the others. */
function Near() {
  const card = 'absolute overflow-hidden rounded-[24px] border-4';
  const edge = { borderColor: 'var(--l-bg)', boxShadow: '0 22px 40px -22px rgb(40 22 84 / .55)' };
  return (
    <>
      <span className={cn(card, 'top-16 left-1 h-[212px] w-[150px] -rotate-10')} style={edge}>
        <Shot src={faceA} />
      </span>
      <span className={cn(card, 'top-16 right-1 h-[212px] w-[150px] rotate-10')} style={edge}>
        <Shot src={faceB} />
      </span>
      <span className={cn(card, 'top-11 left-1/2 h-[262px] w-[182px] -translate-x-1/2')} style={edge}>
        <Shot src={person} at="50% 22%" />
      </span>
      <Yes size={70} className="top-[262px] left-1/2 -translate-x-1/2" />
    </>
  );
}

/** Two people, and the three answers to what they look for. */
function Intentions() {
  const answers: readonly { glyph: GlyphName; text: string }[] = [
    { glyph: 'heartLine', text: app.intention_serious },
    { glyph: 'common', text: app.intention_marriage },
    { glyph: 'people', text: app.intention_friendship },
  ];
  return (
    <>
      {[faceC, faceD].map((face, i) => (
        <span key={face} className={cn('absolute top-8 size-[164px] overflow-hidden rounded-full border-4', i === 0 ? 'left-4' : 'right-4')} style={{ borderColor: 'var(--l-bg)', boxShadow: '0 0 0 4px var(--l-primary)' }}>
          <Shot src={face} />
        </span>
      ))}
      <Yes size={60} className="top-[158px] left-1/2 -translate-x-1/2" />
      <span className="absolute inset-x-0 bottom-3 flex flex-wrap justify-center gap-2.5">
        {answers.map(({ glyph, text }, i) => (
          <span key={text} className={cn('flex h-11 items-center gap-2 rounded-full px-4.5', i === 0 && 'mx-[25%]')} style={i === 0 ? { background: 'var(--l-moneyfill)', color: '#fff' } : { background: 'var(--l-surfacedialog)', boxShadow: 'inset 0 0 0 1px var(--l-line)', color: 'var(--l-text)' }}>
            <Glyph name={glyph} size={20} />
            <Words role="label" ink="inherit">
              {text}
            </Words>
          </span>
        ))}
      </span>
    </>
  );
}

/** Two lines of a talk, and a number that stays hidden. */
function Safe() {
  return (
    <span className="absolute inset-x-8 top-8 grid h-[292px] content-start gap-3 p-4.5" style={{ borderRadius: 28, background: 'var(--l-surfacedialog)', boxShadow: '0 24px 44px -26px rgb(40 22 84 / .5), inset 0 0 0 1px var(--l-line)' }}>
      <span className="flex items-center gap-3 border-b pb-3" style={{ borderColor: 'var(--l-line)' }}>
        <span className="size-12 overflow-hidden rounded-full">
          <Shot src={faceB} />
        </span>
        <span>
          <Words role="bodystrong">{sample.her}</Words>
          <Words role="caption" style={{ color: 'var(--l-onlinetext)' }}>
            {app.chat_online}
          </Words>
        </span>
      </span>
      <Words className="w-fit rounded-[20px] px-4 py-2" style={{ background: 'var(--l-bubblein)' }}>
        {app.intro_sample_their_line}
      </Words>
      <Words ink="inherit" className="ms-auto w-fit rounded-[20px] px-4 py-2" style={{ background: 'var(--l-bubbleout)', color: '#fff' }}>
        {app.intro_sample_my_line}
      </Words>
      <span className="absolute inset-x-6 -bottom-6 flex h-12.5 items-center justify-between rounded-full px-4.5" style={{ background: 'var(--l-surfacedialog)', boxShadow: '0 14px 26px -14px rgb(40 22 84 / .45), inset 0 0 0 1px var(--l-line)', color: 'var(--l-primary)' }}>
        <Glyph name="phone" size={20} />
        <span className="tracking-[4px]" style={{ color: 'var(--l-text2)' }}>
          {'•••• ••• ••••'}
        </span>
        <Glyph name="lock" size={20} />
      </span>
    </span>
  );
}

/** The step of the questions: how many stand ready, and whether it can be passed. */
function Questions({ values }: { values: ControlValues }) {
  const ready = (values['signup.answers_ready'] ?? ownValue('signup.answers_ready')) as number;
  const skip = values['signup.answers_skip'] !== false;
  return (
    <div className="absolute inset-0 overflow-hidden px-5" style={{ background: GROUND }}>
      <div className="mt-13 flex h-11 items-center gap-3" style={{ color: 'var(--l-text)' }}>
        <Glyph name="back" size={22} />
        <span className="h-1 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--l-linestrong)' }}>
          <span className="block h-full w-3/5 rounded-full" style={{ background: 'linear-gradient(to left, var(--l-primary), #d12e8c)' }} />
        </span>
        {skip && (
          <Spot id="signup.answers_skip" round={16} className="px-1.5 py-1">
            <Words role="label" ink="text2">
              {app.onboarding_skip}
            </Words>
          </Spot>
        )}
      </div>
      <Words role="labelsm" ink="primary" className="mt-7">
        {app.onboarding_prompts_kicker}
      </Words>
      <Words role="h1">{app.onboarding_prompts_title}</Words>
      <Spot id="signup.answers_ready" round={24} className="mt-5 grid gap-2.5">
        {sample.questions.slice(0, ready).map(({ ask, like }) => (
          <span key={ask} className="grid animate-in rounded-[20px] px-4.5 py-3 fade-in-0" style={{ background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' }}>
            <Words role="bodystrong">{ask}</Words>
            <Words role="bodysm" ink="text3">
              {like}
            </Words>
          </span>
        ))}
      </Spot>
      <span className="mt-2.5 flex h-12.5 items-center justify-center gap-2 rounded-[20px]" style={{ background: 'var(--l-primarytint)', color: 'var(--l-primary)' }}>
        <Glyph name="plus" size={20} />
        <Words role="label" ink="inherit">
          {app.onboarding_prompts_add}
        </Words>
      </span>
      <Main text={app.onboarding_continue} low />
    </div>
  );
}

/** The offer to hide from people one knows: what somebody wants to be sure of first, and the two ways on. */
function Hide() {
  const promises: { tint: string; glyph: GlyphName; text: string }[] = [
    { tint: 'tintviolet', glyph: 'contacts', text: app.hide_offer_unread },
    { tint: 'tintmint', glyph: 'bellOff', text: app.hide_offer_untold },
  ];
  return (
    <div key="hide" className="animate-in fade-in-0">
      <StepHead kicker={app.hide_offer_kicker} title={app.hide_offer_title} line={app.hide_offer_line} />
      <div className="mt-6 grid gap-3">
        {promises.map(({ tint, glyph, text }) => (
          <span key={text} className="flex items-center gap-3">
            <Disc glyph={glyph} size={40} icon={20} className="rounded-[13px]" style={{ background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }} />
            <Words className="flex-1 text-balance">{text}</Words>
          </span>
        ))}
      </div>
      <Main text={app.hide_offer_add} />
      <Words role="label" ink="text2" className="absolute inset-x-0 bottom-9.5 text-center">
        {app.hide_offer_later}
      </Words>
    </div>
  );
}

/** The step that comes next where nothing is offered: the first photo. */
function Photos() {
  return (
    <div key="photos" className="animate-in fade-in-0">
      <StepHead kicker={app.onboarding_photos_kicker} title={app.onboarding_photos_title} line={said.onboarding_photos_min(2)} />
      <div className="mt-5 grid h-[290px] grid-cols-[2fr_1fr] grid-rows-2 gap-2.5">
        <span className="row-span-2 grid content-center justify-items-center gap-3 rounded-[24px] border-[1.5px] border-dashed" style={{ borderColor: 'color-mix(in srgb, var(--l-primary) 46%, transparent)', background: 'var(--l-primarytint)', color: 'var(--l-primary)' }}>
          <Disc glyph="camera" size={56} icon={24} style={{ background: 'var(--l-bg)' }} />
          <Words role="label" ink="inherit">
            {app.onboarding_photos_main}
          </Words>
        </span>
        {[0, 1].map((i) => (
          <span key={i} className="grid place-items-center rounded-[24px]" style={{ background: 'var(--l-surfaceempty)', color: 'var(--l-text2)' }}>
            <Glyph name="plus" size={20} />
          </span>
        ))}
      </div>
      <Main text={app.onboarding_photos_choose} low />
    </div>
  );
}

/** The head of those two: how far somebody has come, and what is asked. */
function StepHead({ kicker, title, line }: { kicker: string; title: string; line: string }) {
  return (
    <>
      <div className="mt-13 flex h-11 items-center gap-3" style={{ color: 'var(--l-text)' }}>
        <Glyph name="back" size={22} />
        <span className="h-1 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--l-linestrong)' }}>
          <span className="block h-full w-1/2 rounded-full" style={{ background: 'linear-gradient(to left, var(--l-primary), #d12e8c)' }} />
        </span>
      </div>
      <Words role="labelsm" ink="primary" className="mt-7">
        {kicker}
      </Words>
      <Words role="h1">{title}</Words>
      <Words role="bodysm" ink="text2" className="mt-1 whitespace-pre-line">
        {line}
      </Words>
    </>
  );
}

function Waiting() {
  const steps: { glyph: GlyphName; title: string; line?: string; state: 'done' | 'now' | 'later' }[] = [
    { glyph: 'check', title: app.review_step_sent, state: 'done' },
    { glyph: 'eye', title: app.review_step_look, line: app.review_step_look_line, state: 'now' },
    { glyph: 'discover', title: app.review_step_open, line: app.review_step_open_line, state: 'later' },
  ];
  const paint = {
    done: { background: 'var(--l-tintmint)', color: 'var(--l-tintmint-ink)' },
    now: { background: 'var(--l-primary)', color: 'var(--l-onprimary)' },
    later: { background: 'var(--l-surface3)', color: 'var(--l-text3)' },
  } as const;
  return (
    <div key="waiting" className="grid h-full animate-in content-start justify-items-center pt-14 fade-in-0">
      <span className="relative size-44">
        <svg viewBox="0 0 176 176" className="absolute inset-0 size-full -rotate-90 -scale-y-100" aria-hidden="true">
          <circle cx="88" cy="88" r="85" fill="none" stroke="var(--l-primarytint)" strokeWidth={4} />
          <circle cx="88" cy="88" r="85" fill="none" stroke="var(--l-primary)" strokeWidth={4} strokeLinecap="round" pathLength={100} strokeDasharray="62 100" />
        </svg>
        <span className="absolute inset-2.5 overflow-hidden rounded-full">
          <Shot src={person} at="50% 16%" />
        </span>
        <Disc glyph="clock" size={38} icon={20} className="absolute end-1 bottom-1" style={{ background: 'var(--l-primarytint)', color: 'var(--l-primary)', boxShadow: '0 0 0 3px var(--l-bg)' }} />
      </span>
      <Words role="h1" className="mt-4 text-center">
        {app.review_title}
      </Words>
      <Words ink="text2" className="mt-1 text-center">
        {app.review_body}
      </Words>
      <ol className="mt-5 grid w-full gap-1 p-2" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' }}>
        {steps.map(({ glyph, title, line, state }) => (
          <li key={title} className="flex items-center gap-3 rounded-[16px] px-2.5 py-2.5" style={state === 'now' ? { background: 'var(--l-primarytint)' } : undefined}>
            <Disc glyph={glyph} size={34} icon={18} style={paint[state]} />
            <span>
              <Words role="bodystrong" ink={state === 'later' ? 'text2' : 'text'}>
                {title}
              </Words>
              {line && (
                <Words role="caption" ink="text2" style={{ font: '400 12px/19px var(--font-ui)' }}>
                  {line}
                </Words>
              )}
            </span>
          </li>
        ))}
      </ol>
      <Main text={app.review_fuller} low />
    </div>
  );
}

function Main({ text, low = false, light = false, bottom = low ? 40 : 82 }: { text: string; low?: boolean; light?: boolean; bottom?: number }) {
  return (
    <span className="absolute inset-x-5 flex h-12.5 items-center justify-center rounded-full" style={{ bottom, background: light ? '#fff' : 'var(--l-primaryfill)', color: light ? '#5b2fd9' : '#fff' }}>
      <Words role="label" ink="inherit">
        {text}
      </Words>
    </span>
  );
}
