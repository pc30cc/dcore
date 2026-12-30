import { ownValue, type ControlId, type ControlValues } from '@app/shared';
import { useContext, type ReactNode } from 'react';
import me from '@/assets/preview/poster.webp';
import her from '@/assets/preview/small-c.webp';
import faceA from '@/assets/preview/small-a.webp';
import faceB from '@/assets/preview/small-b.webp';
import faceD from '@/assets/preview/small-d.webp';
import faceE from '@/assets/preview/small-e.webp';
import faceF from '@/assets/preview/small-f.webp';
import { cn } from '@/lib/utils';
import type { GlyphName } from '../glyphs';
import type { LookName } from '../look';
import { LookedContext } from '../looked';
import { Disc, Flow, Glyph, Shot, Spot, Verified, Words } from '../pieces';
import { TabBar } from '../TabBar';
import { app, digits, said, sample } from '../words';

/** The controls of the first words: what they turn shows only before anybody has written. */
const FIRST_WORDS = ['chat.hints', 'chat.hints_count', 'chat.hints_again_hours', 'chat.hint_sentences'] as const satisfies readonly ControlId[];

/**
 * A chat of two who matched: everything a control of the chats turns is on
 * this one screen, the tray of what can be sent open under it. The reminder
 * comes down over it only while its own controls are looked at, as it would
 * on a phone that is doing something else; so does the chat as it began.
 */
export function ThreadScene({ values, look, amount }: { values: ControlValues; look: LookName; amount: (id: 'chat.view_once_days' | 'chat.nudge_hours' | 'chat.hints_again_hours') => string }) {
  const looked = useContext(LookedContext);
  const beginning = FIRST_WORDS.find((id) => id === looked?.id);
  const reminder = looked?.id === 'chat.nudge' || looked?.id === 'chat.nudge_hours';
  const tray = [
    { id: 'photo', glyph: 'image', tint: 'tintviolet', name: app.chat_photo },
    ...(values['chat.gif'] === true ? [{ id: 'gif', glyph: 'gif', tint: 'tintrose', name: app.chat_gif } as const] : []),
    { id: 'plan', glyph: 'shield', tint: 'tintmint', name: app.chat_date_safety },
  ] as const satisfies readonly { id: string; glyph: GlyphName; tint: string; name: string }[];
  return (
    <>
      <div className="absolute inset-0" style={{ background: 'var(--l-surface2)' }} />
      <div className="absolute inset-x-0 top-0 z-10 flex items-end gap-2.5 px-3.5 pt-9 pb-2" style={{ background: 'color-mix(in srgb, var(--l-bg) 94%, transparent)', color: 'var(--l-text)' }}>
        <span className="grid h-11 place-items-center">
          <Glyph name="back" size={22} />
        </span>
        <span className="relative size-10 overflow-hidden rounded-full">
          <Shot src={her} at="50% 18%" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <Words role="bodystrong" style={{ fontWeight: 700 }}>
              {sample.her}
            </Words>
            <Verified look={look} size={15} />
          </span>
          <Words role="caption" style={{ color: 'var(--l-onlinetext)' }}>
            {app.chat_online}
          </Words>
        </span>
        <Flow className="relative flex h-11 items-center gap-5 ps-1">
          {values['calls.video'] !== false && (
            <span key="video" data-flow="video">
              <Spot id="calls.video" round={12} reach={7}>
                <Glyph name="video" size={22} />
              </Spot>
            </span>
          )}
          {values['calls.voice'] !== false && (
            <span key="voice" data-flow="voice">
              <Spot id="calls.voice" round={12} reach={7}>
                <Glyph name="phone" size={22} />
              </Spot>
            </span>
          )}
          <span data-flow="more">
            <Glyph name="more" size={22} />
          </span>
        </Flow>
      </div>

      <Flow className="absolute inset-x-3.5 bottom-[84px] grid content-end gap-2.5">
        <div data-flow="match" className="grid justify-items-center gap-1 pb-1">
          <Matched />
          <Words role="bodystrong" className="mt-2">
            {app.chat_matched_today}
          </Words>
        </div>
        {values['poem.couplet'] !== false && (
          <div data-flow="couplet" className="px-3">
            <Spot id="poem.couplet" round={18}>
              <Couplet />
            </Spot>
          </div>
        )}
        <Bubble key="hello" flow="hello" mine text={sample.hello} time="۱۰:۰۸" />
        <Bubble key="answer" flow="answer" text={sample.answer} time="۱۰:۱۲" />
        <div data-flow="once">
          <Spot id="chat.view_once_days" round={22} className="ms-auto w-fit">
            <div className="flex items-center gap-3 px-3 py-2.5" style={{ borderRadius: 'var(--l-rbubble)', borderEndEndRadius: 'var(--l-rbubbletail)', background: 'var(--l-bg)', boxShadow: '0 1px 2px rgb(40 24 78 / .1)' }}>
              <Disc glyph="eye" size={38} icon={20} style={{ background: 'var(--l-primary)', color: 'var(--l-onprimary)' }} />
              <span>
                <Words role="bodystrong">{app.chat_view_once}</Words>
                <Words role="caption" ink="primary">
                  {app.chat_view_once_tap}
                </Words>
              </span>
              <Note>{amount('chat.view_once_days')}</Note>
            </div>
          </Spot>
        </div>
        <Bubble key="thursday" flow="thursday" mine text={sample.thursday} time="۱۰:۱۵" />
        <div data-flow="tray">
          <Flow className="relative me-auto flex w-fit gap-1 rounded-[22px] p-2.5" style={{ background: 'var(--l-surfacesheet)', boxShadow: 'var(--l-tabbarshadow)' }}>
            {tray.map(({ id, glyph, tint, name }) => {
              const tile = (
                <span className="grid w-19.5 justify-items-center gap-1 py-0.5">
                  <Disc glyph={glyph} size={48} icon={23} className="rounded-[16px]" style={{ background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }} />
                  <Words role="caption">{name}</Words>
                </span>
              );
              return (
                <span key={id} data-flow={id}>
                  {id === 'gif' ? (
                    <Spot id="chat.gif" round={16} reach={2}>
                      {tile}
                    </Spot>
                  ) : (
                    tile
                  )}
                </span>
              );
            })}
          </Flow>
        </div>
      </Flow>

      {beginning && <Beginning id={beginning} values={values} amount={() => amount('chat.hints_again_hours')} />}

      <div className="absolute inset-x-3 bottom-4 flex h-13 items-center gap-2 rounded-full pe-4.5 ps-1.5" style={{ background: 'var(--l-surfacesheet)', boxShadow: 'var(--l-tabbarshadow)', color: 'var(--l-text)' }}>
        <Disc glyph={beginning ? 'plus' : 'close'} size={38} icon={20} style={{ background: 'var(--l-primarytint)', color: 'var(--l-primary)' }} />
        <Words ink="text3" className="flex-1">
          {app.chat_composer_hint}
        </Words>
        <Glyph name="mic" size={22} />
      </div>

      {reminder && values['chat.nudge'] !== false && (
        <div className="absolute inset-x-3 top-9 z-20 animate-in duration-320 ease-enter fade-in-0 slide-in-from-top-6">
          <Spot id={looked.id} round={22}>
            <div className="flex items-start gap-3 rounded-[22px] p-3.5" style={{ background: 'var(--l-surfacesheet)', boxShadow: '0 18px 40px -14px rgb(20 10 50 / .5)' }}>
              <span className="grid size-10 shrink-0 place-items-center rounded-[12px] text-white" style={{ background: 'var(--l-moneyfill)' }}>
                <Glyph name="heart" size={21} />
              </span>
              <span className="min-w-0 flex-1">
                <Words role="bodystrong" style={{ fontWeight: 700 }}>
                  {sample.nudgeTitle}
                </Words>
                <Words role="bodysm" ink="text2">
                  {sample.nudgeBody}
                </Words>
              </span>
              <Note>{amount('chat.nudge_hours')}</Note>
            </div>
          </Spot>
        </div>
      )}
    </>
  );
}

/**
 * The same chat before anybody has written in it: the first words over the
 * field, made of the two profiles, or the plain sentences where these have
 * nothing in common. A match that stayed silent for the hours beside its day
 * is offered the best two once more.
 */
function Beginning({ id, values, amount }: { id: (typeof FIRST_WORDS)[number]; values: ControlValues; amount: () => string }) {
  const number = (of: 'chat.hints_count' | 'chat.hints_again_hours') => Number(values[of] ?? ownValue(of));
  const again = id === 'chat.hints_again_hours';
  const plain = id === 'chat.hint_sentences';
  const days = again ? Math.floor(number('chat.hints_again_hours') / 24) : 0;
  const sentences = (values['chat.hint_sentences'] as readonly string[] | null | undefined) ?? app.hint_plain;
  const words: readonly { known?: string; asks: string }[] = plain ? sentences.map((asks) => ({ asks })) : sample.firstWords;
  const shown = Math.min(number('chat.hints_count'), again ? 2 : 3);
  return (
    <div className="absolute inset-0 animate-in duration-240 ease-enter fade-in-0" style={{ background: 'var(--l-surface2)' }}>
      <div className="absolute inset-x-6 top-24 bottom-38 grid content-center justify-items-center gap-1">
        <Matched />
        <span className="mt-2 flex items-center gap-2">
          <Words role="bodystrong" className="whitespace-nowrap">
            {days === 0 ? app.chat_matched_today : days === 1 ? app.chat_matched_yesterday : said.chat_matched_days(days)}
          </Words>
          {again && <Note>{amount()}</Note>}
        </span>
        {!plain && (
          <Words role="bodysm" ink="text2">
            {said.chat_shared_into(sample.interests[1])}
          </Words>
        )}
        {values['poem.couplet'] !== false && (
          <div className="mt-4 w-full">
            <Couplet />
          </div>
        )}
      </div>
      {values['chat.hints'] !== false && (
        <Spot id={id} round={24} className="absolute inset-x-3 bottom-[78px] w-auto">
          <Flow className="flex gap-2 overflow-hidden rounded-[24px]">
            {words.slice(0, shown).map(({ known, asks }) => (
              <div key={asks} data-flow={asks} className="grid min-h-12 max-w-80 shrink-0 content-center rounded-[24px] px-4 py-[9px]" style={{ background: 'var(--l-surfacesheet)', boxShadow: 'var(--l-segshadow)' }}>
                {known && (
                  <Words role="bodysm" ink="text2">
                    {known}
                  </Words>
                )}
                <Words role="labelsm">{asks}</Words>
              </div>
            ))}
          </Flow>
        </Spot>
      )}
    </div>
  );
}

/** The two who matched, with the heart between them. */
function Matched() {
  return (
    <span className="relative flex">
      <Face src={me} />
      <Face src={her} className="-ms-4" />
      <span className="absolute start-1/2 bottom-[-7px] grid size-7 translate-x-1/2 place-items-center rounded-full text-white" style={{ background: 'var(--l-likefill)', boxShadow: '0 0 0 3px var(--l-surface2)' }}>
        <Glyph name="heart" size={14} />
      </span>
    </span>
  );
}

/** The couplet the two of a match share. */
function Couplet() {
  return (
    <div className="grid justify-items-center gap-0.5 rounded-[18px] px-3 py-3 text-center" style={{ background: 'linear-gradient(180deg, #FBF3DF, #F5E7C6)', boxShadow: 'inset 0 0 0 1px #E2C98F, 0 8px 18px -14px rgb(90 60 10 / .5)', color: '#3A2A12' }}>
      <span className="text-[12px] leading-[19px] font-bold text-[#8A5A12]">{app.poem_shared_title}</span>
      {sample.couplet.map((half) => (
        <span key={half} className="block" style={{ font: '500 17px/33px "Poem Nastaliq", var(--font-ui)' }}>
          {half}
        </span>
      ))}
    </div>
  );
}

/** What the phone itself does not say: a control's number, beside the thing it is about. */
export function Note({ children }: { children: ReactNode }) {
  return (
    <span className="flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5" style={{ background: 'var(--l-tintsand)', color: 'var(--l-tintsand-ink)' }}>
      <Glyph name="clock" size={14} />
      <Words role="captionstrong" ink="inherit">
        {children}
      </Words>
    </span>
  );
}

function Face({ src, className }: { src: string; className?: string }) {
  return (
    <span className={cn('size-15 overflow-hidden rounded-full', className)} style={{ boxShadow: '0 0 0 3px var(--l-surface2)' }}>
      <Shot src={src} at="50% 16%" />
    </span>
  );
}

function Bubble({ flow, text, time, mine = false }: { flow: string; text: string; time: string; mine?: boolean }) {
  return (
    <div data-flow={flow} className={cn('flex w-fit max-w-[290px] items-end gap-2.5 px-3.5 py-2', mine ? 'me-auto' : 'ms-auto')} style={{ borderRadius: 'var(--l-rbubble)', ...(mine ? { borderEndStartRadius: 'var(--l-rbubbletail)', background: 'var(--l-bubbleout)', color: 'var(--l-onbubbleout)' } : { borderEndEndRadius: 'var(--l-rbubbletail)', background: 'var(--l-bg)', color: 'var(--l-onbubblein)', boxShadow: '0 1px 2px rgb(40 24 78 / .1)' }) }}>
      <Words ink="inherit">{text}</Words>
      <span className="flex items-center gap-1 pb-0.5 text-[11px] leading-[16px] opacity-75">
        {time}
        {mine && <Glyph name="checkDouble" size={14} />}
      </span>
    </div>
  );
}

/** The list of chats, for the app that opens with it. */
export function ChatListScene({ values, look }: { values: ControlValues; look: LookName }) {
  const matches = [faceA, faceE, faceB, faceF];
  const faces = [faceD, her, faceF, faceA, faceB];
  return (
    <>
      <div className="absolute inset-0 overflow-hidden px-5 pt-13" style={{ background: 'var(--l-bg)' }}>
        <Words role="h1" className="flex h-14 items-center">
          {app.tab_chats}
        </Words>
        <Words ink="text3" className="flex h-11.5 items-center rounded-full px-5" style={{ background: 'var(--l-surfacefield)' }}>
          {app.chats_search}
        </Words>
        <Words role="section" ink="text2" className="mt-4">
          {said.chat_matches}
        </Words>
        <div className="mt-2 flex gap-3">
          {matches.map((face) => (
            <span key={face} className="size-[70px] shrink-0 rounded-full p-[5px]" style={{ background: 'linear-gradient(var(--l-bg), var(--l-bg)) content-box, var(--l-moneyfill) border-box', border: '2.5px solid transparent', backgroundClip: 'padding-box, border-box' }}>
              <span className="block size-full overflow-hidden rounded-full">
                <Shot src={face} at="50% 18%" />
              </span>
            </span>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          {sample.filters.map((filter, i) => (
            <span key={filter} className="flex h-8.5 items-center rounded-full px-3.5" style={{ background: i === 0 ? 'var(--l-primarytint)' : 'var(--l-surface2)' }}>
              <Words role="labelsm" ink={i === 0 ? 'primary' : 'text2'} style={{ font: `${i === 0 ? 700 : 500} 13px/20px var(--font-ui)` }}>
                {filter}
              </Words>
            </span>
          ))}
        </div>
        <div className="mt-3 grid gap-1">
          {sample.chats.map((chat, i) => {
            const unread = 'unread' in chat ? chat.unread : 0;
            return (
              <div key={chat.name} className="flex h-17 items-center gap-3">
                <span className="size-13.5 shrink-0 overflow-hidden rounded-full">
                  <Shot src={faces[i] ?? her} at="50% 18%" />
                </span>
                <span className="min-w-0 flex-1">
                  <Words role="bodystrong" style={{ fontWeight: 700 }}>
                    {chat.name}
                  </Words>
                  <Words role="bodysm" ink="text2" className="truncate" style={'live' in chat ? { color: 'var(--l-onlinetext)', fontWeight: 500 } : {}}>
                    {chat.line}
                  </Words>
                </span>
                <span className="grid justify-items-end gap-1">
                  <Words role="caption" ink={unread > 0 ? 'primary' : 'text3'}>
                    {chat.time}
                  </Words>
                  <span className={cn('grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px] font-bold', unread === 0 && 'invisible')} style={{ background: 'var(--l-unreadfill)', color: 'var(--l-onunread)' }}>
                    {digits(unread)}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <TabBar values={values} look={look} at="chats" />
    </>
  );
}
