import type { ControlValues } from '@app/shared';
import type { CSSProperties } from 'react';
import person from '@/assets/preview/person.webp';
import me from '@/assets/preview/poster.webp';
import type { GlyphName } from '../glyphs';
import { Disc, Glyph, Shot, Spot, Words } from '../pieces';
import { app, sample } from '../words';
import { Note } from './ChatScenes';

/** Smoke: what a call's words and buttons lie on over a picture. */
const SMOKE = { background: 'rgb(16 14 22 / .5)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .22)' } as const;
const QUIET = { background: 'rgb(255 255 255 / .16)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .24)', color: '#fff' } as const;
const ON = { background: '#fff', color: '#17131F' } as const;
const END = { background: '#E0323E', color: '#fff' } as const;

/** A call over the screen it came over: a video call with its buttons, or a ring with its short answers open. */
export function CallScene({ shown, values, amount }: { shown: 'video' | 'ring'; values: ControlValues; amount: (id: 'calls.video_buttons_seconds') => string }) {
  const answers = values['calls.replies'] as readonly string[] | null | undefined;
  return (
    <div className="absolute inset-0 z-20 animate-in overflow-hidden text-white duration-320 ease-enter fade-in-0">
      {shown === 'video' ? <VideoCall stay={amount('calls.video_buttons_seconds')} /> : <Ring replies={answers?.length ? answers : [app.call_reply_1, app.call_reply_2, app.call_reply_3]} />}
    </div>
  );
}

/** The other person over the whole screen, one's own picture in its corner, and the buttons that leave after a while. */
function VideoCall({ stay }: { stay: string }) {
  return (
    <>
      <Shot src={person} at="50% 20%" className="absolute inset-0" />
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-34" style={{ background: 'linear-gradient(rgb(0 0 0 / .46), transparent)' }} />
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-64" style={{ background: 'linear-gradient(transparent, rgb(0 0 0 / .58))' }} />
      <span className="absolute inset-x-0 top-10 mx-auto grid w-fit justify-items-center rounded-[20px] px-5 py-1" style={SMOKE}>
        <Words role="bodystrong" ink="onphoto" style={{ fontWeight: 700 }}>
          {sample.her}
        </Words>
        <Words role="caption" ink="onphoto">
          {CLOCK}
        </Words>
      </span>
      <Disc glyph="more" size={42} className="absolute end-3.5 top-10.5" style={SMOKE} />
      <span className="absolute end-3.5 top-24 h-[144px] w-[102px] overflow-hidden rounded-[24px]" style={{ boxShadow: '0 10px 24px -10px rgb(0 0 0 / .6)' }}>
        <Shot src={me} at="50% 16%" />
      </span>
      <div className="absolute inset-x-3 bottom-4">
        <span className="absolute inset-x-0 -top-10.5 grid place-items-center">
          <Note>{stay}</Note>
        </span>
        <Spot id="calls.video_buttons_seconds" round={36}>
          <div className="flex items-end justify-around rounded-[36px] px-2 pt-2.5 pb-2" style={SMOKE}>
            <Button glyph="flipCamera" word={app.call_word_flip} style={QUIET} />
            <Button glyph="mic" word={app.call_action_mic} style={ON} />
            <Button glyph="phoneDown" word={app.call_word_end} style={END} large />
            <Button glyph="video" word={app.call_action_camera} style={ON} />
            <Button glyph="message" word={app.call_action_message} style={QUIET} />
          </div>
        </Spot>
      </div>
    </>
  );
}

function Button({ glyph, word, style, large = false }: { glyph: GlyphName; word: string; style: CSSProperties; large?: boolean }) {
  return (
    <span className="grid w-16 justify-items-center gap-1">
      <Disc glyph={glyph} size={large ? 66 : 52} icon={large ? 30 : 22} style={style} />
      <Words role="caption" ink="onphoto">
        {word}
      </Words>
    </span>
  );
}

/** Somebody rings, and the answers that go with one press are open. An answer still being written keeps its row. */
function Ring({ replies }: { replies: readonly string[] }) {
  return (
    <>
      <span aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(105deg, #7A2F6B, #3B1F6E 46%, #2A1C74)' }} />
      <span aria-hidden="true" className="absolute inset-0" style={{ maskImage: 'linear-gradient(#000 36%, rgb(0 0 0 / .16))', WebkitMaskImage: 'linear-gradient(#000 36%, rgb(0 0 0 / .16))' }}>
        <Shot src={person} at="50% 20%" className="absolute inset-0 scale-125" style={{ filter: 'blur(34px) saturate(1.7) brightness(.66)' }} />
      </span>
      <div className="absolute inset-x-0 top-42 grid justify-items-center">
        <span className="relative grid size-40 place-items-center">
          {[1.16, 1.46].map((reach, i) => (
            <span key={reach} aria-hidden="true" className="absolute inset-0 rounded-full" style={{ transform: `scale(${reach})`, boxShadow: `inset 0 0 0 1px rgb(255 255 255 / ${i === 0 ? 0.5 : 0.22})`, background: 'rgb(255 255 255 / .05)' }} />
          ))}
          <span className="size-full overflow-hidden rounded-full" style={{ boxShadow: '0 0 0 3px #fff, 0 16px 36px -6px rgb(0 0 0 / .4)' }}>
            <Shot src={person} at="50% 12%" className="origin-[52%_30%] scale-125" />
          </span>
        </span>
        <Words role="h1" ink="onphoto" className="mt-8">
          {sample.her}
        </Words>
        <Words role="body" ink="onphoto">
          {app.call_status_incoming_audio}
        </Words>
      </div>
      <span aria-hidden="true" className="absolute inset-0" style={{ background: 'rgb(20 12 40 / .34)' }} />
      <div className="absolute inset-x-3 bottom-3">
        <Spot id="calls.replies" round={32} reach={4}>
          <div className="grid gap-2 rounded-[32px] p-3 pt-6" style={{ background: 'linear-gradient(105deg, rgb(110 44 110 / .92), rgb(48 30 118 / .92))', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .42)' }}>
            <span aria-hidden="true" className="absolute inset-x-0 top-2.5 mx-auto h-1 w-9 rounded-full bg-white/45" />
            <Words role="h3" ink="onphoto" className="px-2">
              {app.call_action_reply}
            </Words>
            {replies.map((reply, at) => (
              <Words key={at} role="bodystrong" ink="onphoto" className="min-h-11.5 rounded-[20px] bg-white/14 px-4 py-2.5">
                {reply}
              </Words>
            ))}
            <span className="flex items-center gap-3 px-1 py-1">
              <span className="grid size-10 place-items-center rounded-full bg-white/18">
                <Glyph name="pencil" size={20} />
              </span>
              <Words role="bodystrong" ink="onphoto">
                {app.call_reply_own}
              </Words>
            </span>
          </div>
        </Spot>
      </div>
    </>
  );
}

const CLOCK = '۱۲:۳۴';
