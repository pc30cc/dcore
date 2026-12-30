import type { ControlValues } from '@app/shared';
import type { Looked } from '../looked';

/**
 * The page of the way in that the phone shows, by what the panel's attention
 * is on: what a first run swipes through, the questions, the offer to hide
 * (or the first photo, which comes next without it), or else the end of it,
 * which is the wait for somebody to look first or straight into the app.
 */
export function signupPage(values: ControlValues, looked: Looked | null): 'welcome' | 'questions' | 'hide' | 'photos' | 'waits' | 'ready' {
  if (looked?.id === 'signup.welcome') return 'welcome';
  if (looked?.id === 'signup.answers_skip' || looked?.id === 'signup.answers_ready') return 'questions';
  if (looked?.id === 'hide.signup') return values['hide.signup'] === false || values['safety.hide'] === false ? 'photos' : 'hide';
  return values['signup.waitlist'] === true ? 'waits' : 'ready';
}
