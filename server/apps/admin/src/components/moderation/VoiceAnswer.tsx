import type { AdminProfilePrompt } from '@app/shared';
import { useI18n } from '@/i18n/useI18n';
import { formatDuration } from '@/lib/format';

/**
 * A prompt answered with a recording: its length and a player on its signed
 * CDN link (loaded only when played). Without a link (no CDN set up) only the
 * length shows.
 */
export function VoiceAnswer({ voice, label }: { voice: NonNullable<AdminProfilePrompt['voice']>; label: string }) {
  const { t, locale } = useI18n();
  const length = formatDuration(Math.round(voice.durationMs / 1_000), locale);
  return (
    <span className="grid gap-2">
      <span className="text-muted-foreground">{t('user.voiceAnswerLength', { length })}</span>
      {voice.url && <audio controls preload="none" src={voice.url} aria-label={t('user.voiceAnswerPlay', { prompt: label })} className="h-9 w-full max-w-xs" />}
    </span>
  );
}

/** A prompt's answer as the panel shows it: its text, its recording, or "Voice answer" when neither came. */
export function PromptAnswer({ prompt, label }: { prompt: Pick<AdminProfilePrompt, 'answer' | 'voice'>; label: string }) {
  const { t } = useI18n();
  if (prompt.answer !== null) return <>{prompt.answer}</>;
  if (prompt.voice) return <VoiceAnswer voice={prompt.voice} label={label} />;
  return <span className="text-muted-foreground italic">{t('user.voiceAnswer')}</span>;
}
