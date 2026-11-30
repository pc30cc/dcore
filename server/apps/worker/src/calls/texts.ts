import type { PushText } from '@app/shared';
import { pushText } from '@app/shared/server';
import { firstName, type PushLocale, type PushOverrides } from '../push/texts.js';

/**
 * The missed-call notification, in the person's language, in the words of
 * the app's own call notifications (shared push templates `push.call.*`,
 * overridable from the panel). Generic unless the person turned previews
 * on; with previews it names the caller by first name only. Sent only while
 * the person's `calls` switch is on; the switch never silences the ring
 * itself.
 */
export function missedCallText(locale: PushLocale, kind: 'audio' | 'video', previews: boolean, callerName: string | undefined, overrides?: PushOverrides): PushText {
  const name = callerName ? firstName(callerName) : '';
  return {
    title: pushText(kind === 'audio' ? 'push.call.audio' : 'push.call.video', locale, overrides),
    body: previews && name ? pushText('push.call.named', locale, overrides, { name }) : pushText('push.call.body', locale, overrides),
  };
}
