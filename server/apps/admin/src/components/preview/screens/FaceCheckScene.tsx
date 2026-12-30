import type { ControlValues } from '@app/shared';
import person from '@/assets/preview/poster.webp';
import type { GlyphName } from '../glyphs';
import { auroraStyle, type LookName } from '../look';
import { Disc, Glyph, Shot, Spot, Verified, Words } from '../pieces';
import { app } from '../words';

/** «نشون بده خودتی» as the app draws it: what it is, or its `film` with the ring that fills in a movement's own seconds. */
export function FaceCheckScene({ values, look, film }: { values: ControlValues; look: LookName; film: boolean }) {
  return (
    <div className="absolute inset-0 overflow-hidden text-white" style={auroraStyle(look)}>
      {film ? <Film seconds={typeof values['verify.seconds'] === 'number' ? values['verify.seconds'] : 4} /> : <Why look={look} gift={values['profile.face_check_gift'] !== false} />}
      <Disc glyph="back" size={44} className="absolute start-3 top-11" style={{ background: 'rgb(20 9 40 / .5)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .2)' }} />
    </div>
  );
}

const GLASS = { background: 'rgb(20 9 40 / .4)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .2)' } as const;

function Why({ look, gift }: { look: LookName; gift: boolean }) {
  const facts: { tint: string; glyph: GlyphName; title: string; line: string }[] = [
    { tint: 'tintviolet', glyph: 'video', title: app.verify_film_title, line: app.verify_film_line },
    { tint: 'tintrose', glyph: 'person', title: app.verify_team_title, line: app.verify_team_line },
    { tint: 'tintmint', glyph: 'trash', title: app.verify_gone_title, line: app.verify_gone_line },
  ];
  return (
    <div className="grid h-full content-start justify-items-center px-5 pt-22">
      <span className="relative size-38 rounded-full p-2.5" style={{ boxShadow: 'inset 0 0 0 4px rgb(255 255 255 / .4), 0 0 46px 6px rgb(255 255 255 / .26)' }}>
        <span className="block size-full overflow-hidden rounded-full">
          <Shot src={person} at="50% 16%" />
        </span>
        <span className="absolute -end-0.5 bottom-0">
          <Verified look={look} size={50} edge />
        </span>
      </span>
      <Words role="h1" ink="inherit" className="mt-5">
        {app.verify_title}
      </Words>
      <Spot id="profile.face_check_gift" round={16} reach={7} className="mt-1 max-w-76 text-center">
        <Words ink="inherit" className="text-balance text-white/92">
          {gift ? app.verify_why_gift : app.verify_why_line}
        </Words>
      </Spot>
      <div className="mt-6 grid w-full gap-3.5 rounded-[24px] p-4" style={GLASS}>
        {facts.map(({ tint, glyph, title, line }) => (
          <span key={title} className="flex items-center gap-3.5">
            <Disc glyph={glyph} size={44} icon={22} className="rounded-[14px]" style={{ background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }} />
            <span className="flex-1">
              <Words role="bodystrong" ink="inherit">
                {title}
              </Words>
              <Words role="bodysm" ink="inherit" className="text-balance text-white/86">
                {line}
              </Words>
            </span>
          </span>
        ))}
      </div>
      <span className="mt-4 flex items-center gap-2 text-white/86">
        <Glyph name="lock" size={17} />
        <Words role="bodysm" ink="inherit">
          {app.verify_private}
        </Words>
      </span>
      <span className="absolute inset-x-5 bottom-21 grid h-14 place-items-center rounded-full bg-white" style={{ color: auroraStyle('white').backgroundColor }}>
        <Words role="label" ink="inherit">
          {app.verify_start}
        </Words>
      </span>
      <Words role="labelsm" ink="inherit" className="absolute inset-x-0 bottom-12 text-center text-white/92">
        {app.verify_later}
      </Words>
    </div>
  );
}

/** In front of the camera: the first movement, with its own half of the ring. */
function Film({ seconds }: { seconds: number }) {
  return (
    <div className="absolute inset-0" style={{ background: 'rgb(20 9 40 / .5)' }}>
      <Words role="h1" ink="inherit" className="absolute inset-x-5 top-31 text-center">
        {app.verify_turn_right}
      </Words>
      <Spot id="verify.seconds" round={190} reach={12} className="absolute start-10.5 top-52 h-[418px] w-[306px]">
        <span className="absolute inset-3 overflow-hidden rounded-[50%]">
          <Shot src={person} at="50% 12%" style={{ transform: 'scale(1.5)', transformOrigin: '50% 30%' }} />
        </span>
        <svg viewBox="0 0 306 418" className="absolute inset-0 size-full" aria-hidden="true">
          {HALVES.map((half) => (
            <path key={half} d={half} fill="none" stroke="#fff" strokeOpacity={0.26} strokeWidth={6} strokeLinecap="round" />
          ))}
          <path key={seconds} d={HALVES[0]} pathLength={100} fill="none" stroke="#fff" strokeWidth={6} strokeLinecap="round" strokeDasharray="100 100" style={{ animation: `phone-fill ${seconds}s linear infinite` }} />
        </svg>
      </Spot>
      <span className="absolute start-1/2 bottom-26 flex h-12 translate-x-1/2 items-center gap-2 rounded-full px-4" style={GLASS}>
        <span className="size-2.5 rounded-full bg-[#FF4D5E]" />
        <Words role="bodysm" ink="inherit" className="whitespace-nowrap">
          {app.verify_rolling}
        </Words>
      </span>
    </div>
  );
}

/** The two halves of the ring, from the top: the first is read first, on the left in Persian. */
const HALVES = ['M141 3.6A150 206 0 0 0 141 414.4', 'M165 3.6A150 206 0 0 1 165 414.4'] as const;
