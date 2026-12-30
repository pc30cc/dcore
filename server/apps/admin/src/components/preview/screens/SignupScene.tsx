import type { ControlValues } from '@app/shared';
import person from '@/assets/preview/poster.webp';
import type { GlyphName } from '../glyphs';
import { Disc, Shot, Spot, Words } from '../pieces';
import { app, digits, said, sample } from '../words';

/** The end of signing up: straight into the app, or the wait for somebody of the team to look first. */
export function SignupScene({ values }: { values: ControlValues }) {
  return (
    <Spot id="signup.waitlist" round={0} reach={-6} className="absolute inset-0 overflow-hidden px-5" style={{ background: 'radial-gradient(120% 60% at 50% -6%, color-mix(in srgb, var(--l-primary) 14%, transparent), transparent 60%), var(--l-bg)' }}>
      {values['signup.waitlist'] === true ? <Waiting /> : <Ready />}
    </Spot>
  );
}

function Ready() {
  return (
    <div key="ready" className="grid h-full animate-in content-start justify-items-center pt-21 fade-in-0">
      <div className="relative h-[378px] w-[266px] overflow-hidden rounded-[24px]" style={{ boxShadow: '0 26px 50px -26px rgb(40 22 84 / .5)' }}>
        <Shot src={person} at="50% 22%" />
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/2" style={{ background: 'var(--l-photoscrimbottom)' }} />
        <span className="absolute inset-x-4.5 bottom-4">
          <Words role="h2" ink="onphoto">{`${sample.me}، ${digits(sample.meAge)}`}</Words>
          <Words role="bodysm" ink="onphoto2">
            {sample.meCity}
          </Words>
        </span>
      </div>
      <Words role="display" className="mt-9 flex gap-2" style={{ font: '700 30px/48px var(--font-ui)' }}>
        <span>{said.onboarding_done_title}</span>
        <span style={{ color: 'var(--l-primary)' }}>{`${sample.me}!`}</span>
      </Words>
      <Main text={app.onboarding_done_go} />
      <Words role="bodystrong" ink="primary" className="absolute inset-x-0 bottom-9 text-center">
        {app.onboarding_done_profile}
      </Words>
    </div>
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

function Main({ text, low = false }: { text: string; low?: boolean }) {
  return (
    <span className="absolute inset-x-5 flex h-12.5 items-center justify-center rounded-full" style={{ bottom: low ? 40 : 82, background: 'var(--l-primaryfill)', color: '#fff' }}>
      <Words role="label" ink="inherit">
        {text}
      </Words>
    </span>
  );
}
