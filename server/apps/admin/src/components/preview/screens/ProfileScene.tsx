import type { ControlValues } from '@app/shared';
import { useContext } from 'react';
import person from '@/assets/preview/person.webp';
import second from '@/assets/preview/page.webp';
import third from '@/assets/preview/door.webp';
import type { GlyphName } from '../glyphs';
import type { LookName } from '../look';
import { LookedContext } from '../looked';
import { Disc, Flow, Glyph, Shot, Spot, Verified, Words } from '../pieces';
import { app, digits, sample } from '../words';
import { FaceCheckScene } from './FaceCheckScene';

/**
 * Somebody's profile: the photo with its short film, what they say of
 * themselves, and the links they may put on it. What belongs to the face
 * check itself shows on its own page, while it is looked at.
 */
export function ProfileScene({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext);
  if (values['profile.face_check'] === true && (looked?.id === 'profile.face_check_gift' || looked?.id === 'verify.seconds')) return <FaceCheckScene values={values} look={look} film={looked.id === 'verify.seconds'} />;
  return <Profile values={values} look={look} />;
}

function Profile({ values, look }: { values: ControlValues; look: LookName }) {
  const film = values['profile.video'] === true;
  const seconds = typeof values['profile.video_seconds'] === 'number' ? values['profile.video_seconds'] : 15;
  const links: { id: 'profile.instagram' | 'profile.spotify'; glyph: GlyphName; name: string; line: string; plain?: true }[] = [];
  if (values['profile.instagram'] !== false) links.push({ id: 'profile.instagram', glyph: 'at', name: 'Instagram', line: sample.instagram, plain: true });
  if (values['profile.spotify'] !== false) links.push({ id: 'profile.spotify', glyph: 'note', name: 'Spotify', line: app.profile_spotify_playlist });
  return (
    <div data-scroll="" className="absolute inset-0 overflow-y-auto overscroll-contain [scrollbar-width:none]" style={{ background: 'var(--l-bg)' }}>
      <div className="relative h-[352px]">
        <Shot src={person} at="50% 12%" />
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-32" style={{ background: 'var(--l-photoscrimtop)' }} />
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/5" style={{ background: 'var(--l-photoscrimbottom)' }} />
        <span aria-hidden="true" className="absolute inset-x-3 top-9.5 flex gap-1">
          {[true, false, false].map((on, i) => (
            <span key={i} className="h-1 flex-1 rounded-full" style={{ background: on ? '#fff' : 'rgb(255 255 255 / .4)' }} />
          ))}
        </span>
        <div className="absolute inset-x-3.5 top-13 flex justify-between text-white">
          <Disc glyph="chevronDown" size={40} style={{ background: 'var(--l-photochipfill)' }} />
          <Disc glyph="more" size={40} style={{ background: 'var(--l-photochipfill)' }} />
        </div>
        <div className="absolute inset-x-5 bottom-12 flex items-end justify-between">
          <span>
            <span className="flex items-center gap-2">
              <Words role="namephoto" ink="onphoto">{`${sample.her}، ${digits(sample.herAge)}`}</Words>
              {values['profile.face_check'] === true && (
                <Spot id="profile.face_check" round={11} reach={4}>
                  <Verified look={look} size={21} />
                </Spot>
              )}
            </span>
            <Words role="bodysm" ink="onphoto2">
              {sample.herPlace}
            </Words>
          </span>
          {film && (
            <Spot id="profile.video" also={{ id: 'profile.video_seconds' }} round={20} className="animate-in fade-in-0 zoom-in-90">
              <span className="flex h-9.5 items-center gap-1.5 rounded-full ps-3 pe-3.5 text-white" style={{ background: 'var(--l-photochipfill)', boxShadow: 'inset 0 0 0 1px var(--l-photochipline)' }}>
                <Glyph name="play" size={17} />
                <Words role="captionstrong" ink="inherit">{`${app.card_video_plain} ۰:${digits(seconds).padStart(2, '۰')}`}</Words>
              </span>
            </Spot>
          )}
        </div>
      </div>
      <div className="relative -mt-8 grid gap-4 px-5 pt-5 pb-10" style={{ borderStartStartRadius: 'var(--l-rsheet)', borderStartEndRadius: 'var(--l-rsheet)', background: 'var(--l-bg)' }}>
        <div className="flex items-center gap-3 px-3.5 py-3" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-tintrose)', color: 'var(--l-tintrose-ink)' }}>
          <Disc glyph="endless" size={40} icon={22} style={{ background: 'color-mix(in srgb, currentColor 13%, transparent)' }} />
          <span>
            <Words role="caption" ink="text2">
              {app.profile_goal_label}
            </Words>
            <Words role="h3">{app.profile_view_intention_serious}</Words>
          </span>
        </div>
        <span>
          <Words role="section" ink="text2">
            {app.profile_view_about}
          </Words>
          <Words role="bodylg">{sample.about}</Words>
        </span>
        <Flow className="relative grid gap-3.5">
          {links.length > 0 && (
            <div data-flow="links">
              <Words role="section" ink="text2" className="mb-1.5">
                {app.profile_links}
              </Words>
              <Flow className="relative grid px-1.5 py-1" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' }}>
                {links.map(({ id, glyph, name, line, plain }, i) => (
                  <div key={id} data-flow={id} style={i > 0 ? { borderTop: '1px solid var(--l-line)' } : undefined}>
                    <Spot id={id} round={16} reach={0} className="flex h-13 items-center gap-3 px-3">
                      <Glyph name={glyph} size={21} style={{ color: 'var(--l-primary)' }} />
                      <span dir="ltr" className="text-[15px] font-semibold" style={{ color: 'var(--l-text)', fontFamily: 'var(--font-ui)' }}>
                        {name}
                      </span>
                      <span dir={plain ? 'ltr' : undefined} className="ms-auto text-[13px]" style={{ color: 'var(--l-text2)' }}>
                        {plain ? `@${line}` : line}
                      </span>
                      <Glyph name="chevron" size={18} style={{ color: 'var(--l-text3)' }} />
                    </Spot>
                  </div>
                ))}
              </Flow>
            </div>
          )}
          <div data-flow="quote" className="grid gap-1 px-4 py-3.5" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-tintsand)' }}>
            <span className="text-[13px] leading-[20px] font-medium" style={{ color: 'var(--l-tintsand-ink)' }}>
              {sample.quoteAsk}
            </span>
            <Words role="quote">{sample.quote}</Words>
          </div>
          <div data-flow="chips" className="flex flex-wrap gap-2">
            {sample.interests.map((interest, i) => (
              <span key={interest} className="flex h-9 items-center rounded-full px-3.5" style={{ background: i < 2 ? 'var(--l-primarytint)' : 'var(--l-surface2)' }}>
                <Words role="labelsm" ink={i < 2 ? 'primary' : 'text'}>
                  {interest}
                </Words>
              </span>
            ))}
          </div>
          <div data-flow="photos" className="grid grid-cols-2 gap-2.5">
            {[second, third].map((photo) => (
              <span key={photo} className="h-53 overflow-hidden rounded-[20px]">
                <Shot src={photo} at="50% 30%" />
              </span>
            ))}
          </div>
        </Flow>
      </div>
    </div>
  );
}
