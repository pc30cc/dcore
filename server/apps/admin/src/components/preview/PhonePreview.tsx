import { ownValue, type ControlId, type ControlScreen, type ControlValues } from '@app/shared';
import { useContext, useEffect, useRef, type MouseEvent } from 'react';
import { amount as amountOf, screenName, type NumberControlId } from '@/components/control/words';
import { Segmented } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';
import { effectsOf } from './effects';
import { lookStyle, type LookName } from './look';
import { BadgesContext, callShown, deckOver, inviteShown, LookedContext, type Looked } from './looked';
import './preview.css';
import { CallScene } from './screens/CallScene';
import { ChatListScene, ThreadScene } from './screens/ChatScenes';
import { DiscoverScene } from './screens/DiscoverScene';
import { HomeScene } from './screens/HomeScene';
import { InviteScene } from './screens/InviteScene';
import { LikesScene } from './screens/LikesScene';
import { MoneyScene } from './screens/MoneyScene';
import { PrivacyScene } from './screens/PrivacyScene';
import { ProfileScene } from './screens/ProfileScene';
import { RatePrompt, SettingsScene } from './screens/SettingsScene';
import { signupPage } from './screens/signupPage';
import { SignupScene } from './screens/SignupScene';
import { SocialScene } from './screens/SocialScene';

/** The app's own measure of a screen; how much of it there is room for is `--phone`, less in a low window. */
const WIDTH = 390;
const HEIGHT = 846;

export interface PhonePreviewProps {
  screen: ControlScreen;
  values: ControlValues;
  looked: Looked | null;
  look: LookName;
  onLook: (look: LookName) => void;
  /** A press on something a control owns: the page goes to its row. */
  onPick: (id: ControlId, part?: string) => void;
  /** Why the phone shows what it shows, under it. */
  className?: string;
}

/**
 * The app beside the page, wearing every change that is not published yet:
 * one of its screens drawn in its own colours, type and icons. What the
 * page's attention is on has the accent's ring; a press on the phone leads
 * to the control that owns the place.
 */
export function PhonePreview({ screen, values, looked, look, onLook, onPick, className }: PhonePreviewProps) {
  const { t } = useI18n();
  const glass = useRef<HTMLDivElement>(null);
  const place = looked ? `${looked.id}/${looked.part ?? ''}` : null;
  const call = screen === 'chats' ? callShown(looked, values) : null;
  const invite = screen === 'home' && inviteShown(looked);
  const amount = (id: NumberControlId) => amountOf(t, id, numberOf(values, id));

  // What is being looked at comes into the phone's own view.
  useEffect(() => {
    if (place === null) return;
    const spot = glass.current?.querySelector<HTMLElement>('[data-looked]');
    const scroller = spot?.closest<HTMLElement>('[data-scroll]');
    if (!spot || !scroller) return;
    let top = 0;
    for (let at: HTMLElement | null = spot; at !== null && at !== scroller; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
    const middle = top - (scroller.clientHeight - Math.min(spot.offsetHeight, scroller.clientHeight)) / 2;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo?.({ top: Math.max(0, middle), behavior: still ? 'auto' : 'smooth' });
  }, [place, screen]);

  function pick(event: MouseEvent<HTMLDivElement>) {
    const spot = (event.target as HTMLElement).closest<HTMLElement>('[data-control]');
    if (spot) onPick(spot.dataset['control'] as ControlId, spot.dataset['part']);
  }

  return (
    <section aria-label={t('controls.preview.title')} className={cn('grid justify-items-center gap-3 [--phone:0.7] [@media(max-height:890px)]:[--phone:0.62] [@media(max-height:760px)]:[--phone:0.54]', className)}>
      <div
        className="grid w-full place-items-center rounded-3xl px-4 py-4.5"
        style={{ background: 'radial-gradient(70% 46% at 84% 8%, color-mix(in srgb, #D12E8C 17%, transparent), transparent 72%), radial-gradient(80% 60% at 8% 96%, color-mix(in srgb, #5B2FD9 24%, transparent), transparent 74%), var(--accent)' }}
      >
        <div className="rounded-[38px] bg-[#17131F] p-[7px] shadow-[0_30px_60px_-28px_rgb(40_22_84/.55),inset_0_0_0_1px_rgb(255_255_255/.12)]">
          <div
            role="img"
            aria-label={t('controls.preview.phone', { name: screenName(t, screen) })}
            className="relative overflow-hidden rounded-[31px]"
            style={{ width: `calc(${WIDTH}px * var(--phone))`, height: `calc(${HEIGHT}px * var(--phone))` }}
          >
            <div ref={glass} lang="fa" dir="rtl" onClick={pick} data-screen={screen} data-effects={effectsOf(values)} className="absolute top-0 right-0 overflow-hidden text-start select-none" style={{ ...lookStyle(look), width: WIDTH, height: HEIGHT, transform: 'scale(var(--phone))', transformOrigin: 'top right', background: 'var(--l-bg)' }}>
              <LookedContext value={looked}>
                <BadgesContext value={values['profile.face_check'] === true}>
                  <Scene screen={screen} values={values} look={look} amount={amount} />
                  {call && <CallScene shown={call} values={values} amount={amount} />}
                  {invite && <InviteScene values={values} look={look} />}
                </BadgesContext>
              </LookedContext>
              <StatusBar light={call !== null || invite || (screen === 'discover' && !deckOver(looked) && looked?.id !== 'social.first') || screen === 'profile' || screen === 'money' || (screen === 'signup' && signupPage(values, looked) === 'ready') || (screen === 'everywhere' && looked?.id !== 'brand.links' && looked?.id !== 'safety.hide' && (values['tabs.first'] ?? ownValue('tabs.first')) === 'discover')} />
            </div>
          </div>
        </div>
      </div>
      <Segmented label={t('controls.preview.look')} value={look} options={['white', 'neon'] as const} text={(it) => t(it === 'white' ? 'controls.preview.light' : 'controls.preview.dark')} onChange={onLook} />
      <p className="max-w-72 text-center text-xs leading-relaxed text-balance text-muted-foreground [@media(max-height:930px)]:hidden">
        {t('controls.preview.about')}
      </p>
    </section>
  );
}

function numberOf(values: ControlValues, id: ControlId): number {
  const value = values[id] ?? ownValue(id);
  return typeof value === 'number' ? value : 0;
}

function Scene({ screen, values, look, amount }: { screen: ControlScreen; values: ControlValues; look: LookName; amount: (id: 'chat.view_once_days' | 'chat.nudge_hours' | 'chat.hints_again_hours') => string }) {
  switch (screen) {
    case 'home':
      return <HomeScene values={values} look={look} />;
    case 'discover':
      return <WayAround values={values} look={look} />;
    case 'likes':
      return <LikesScene values={values} look={look} />;
    case 'chats':
      return <ThreadScene values={values} look={look} amount={amount} />;
    case 'profile':
      return <ProfileScene values={values} look={look} />;
    case 'signup':
      return <SignupScene values={values} look={look} />;
    case 'money':
      return <MoneyScene values={values} look={look} />;
    // The brakes have a page of their own, and no phone beside it.
    case 'brakes':
    case 'everywhere':
      return <WholeApp values={values} look={look} />;
  }
}

/** Discover, and the second mode behind its header while that is what is looked at. */
function WayAround({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext)?.id;
  return looked === 'social.first' ? <SocialScene values={values} /> : <DiscoverScene values={values} look={look} />;
}

/** What belongs to the whole of the app, where it is met: at the foot of Settings, over a page, or in every one of them. */
function WholeApp({ values, look }: { values: ControlValues; look: LookName }) {
  const looked = useContext(LookedContext)?.id;
  if (looked === 'brand.links') return <SettingsScene values={values} look={look} />;
  if (looked === 'safety.hide') return <PrivacyScene values={values} look={look} />;
  return (
    <>
      <FirstScene values={values} look={look} />
      {looked === 'rating.ask' && (values['rating.ask'] ?? ownValue('rating.ask')) === true && <RatePrompt />}
    </>
  );
}

/** The screen the app opens with. */
function FirstScene({ values, look }: { values: ControlValues; look: LookName }) {
  switch (values['tabs.first'] ?? ownValue('tabs.first')) {
    case 'discover':
      return <DiscoverScene values={values} look={look} />;
    case 'likes':
      return <LikesScene values={values} look={look} />;
    case 'chats':
      return <ChatListScene values={values} look={look} />;
    default:
      return <HomeScene values={values} look={look} />;
  }
}

/** The phone's own line: the time, the signal and the battery. */
function StatusBar({ light }: { light: boolean }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-30 flex h-8.5 items-center justify-between px-6 text-[13px] font-bold" style={{ color: light ? '#fff' : 'var(--l-text)' }}>
      <span>{CLOCK}</span>
      <svg viewBox="0 0 46 14" width={46} height={14} className="-scale-x-100">
        <path d="M1 12V9M5 12V7M9 12V4.5M13 12V2" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" />
        <rect x="21" y="2" width="21" height="10" rx="3" fill="none" stroke="currentColor" strokeWidth={1.3} opacity={0.6} />
        <rect x="23" y="4" width="14" height="6" rx="1.6" fill="currentColor" />
        <path d="M44 5.6v2.8" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" opacity={0.6} />
      </svg>
    </div>
  );
}

const CLOCK = '۹:۴۱';
