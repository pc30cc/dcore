import { PROFILE_REVIEW_NOTE_MAX, PROFILE_REVIEW_TEXT_MAX, type Locale } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { languageName } from '@/lib/format';
import { useReasons } from '@/lib/queries';

export type SendBackDecision = 'needs-changes' | 'reject';

/** What a new profile is most often sent back for: one press writes it, in the person's language, as the app words it itself. */
const READY = ['no_face', 'low_quality', 'someone_else', 'text_or_contact'] as const;

/**
 * Not letting somebody in as they are: sent back for changes (they may send
 * it again), or refused. The person reads the message; the team's note stays
 * here.
 */
export function SendBack({
  name,
  lang,
  decisions,
  note: withNote = false,
  onSend,
  onClose,
}: {
  name: string;
  lang: Locale;
  decisions: readonly SendBackDecision[];
  note?: boolean;
  onSend: (decision: SendBackDecision, text: string, note: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const reasons = useReasons().data?.photo;
  const [decision, setDecision] = useState<SendBackDecision>(decisions[0] ?? 'needs-changes');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const refuses = decision === 'reject';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return setMissing(true);
    onSend(decision, text.trim(), note.trim());
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('profiles.sendBack.title', { name })}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={submit} noValidate>
          <div className="grid gap-2.5">
            {decisions.length > 1 && (
              <Segmented label={t('profiles.sendBack.how')} value={decision} options={decisions} text={(it) => t(it === 'reject' ? 'profiles.refuse' : 'profiles.needsChanges')} onChange={setDecision} />
            )}
            <DialogDescription>{t(refuses ? 'profiles.refuse.effect' : 'profiles.needsChanges.effect')}</DialogDescription>
          </div>
          <Field
            id={`${id}-text`}
            label={
              <span className="flex w-full items-center gap-2">
                {t('profiles.message', { name })}
                {lang !== locale && <Badge variant="muted">{languageName(lang, locale)}</Badge>}
              </span>
            }
            error={missing ? t('form.required') : undefined}
          >
            {(control) => (
              <Textarea
                {...control}
                dir={lang === 'fa' ? 'rtl' : 'ltr'}
                lang={lang}
                rows={4}
                maxLength={PROFILE_REVIEW_TEXT_MAX}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setMissing(false);
                }}
              />
            )}
          </Field>
          {reasons && (
            <div role="group" aria-label={t('profiles.sendBack.ready')} className="-mt-2 flex flex-wrap gap-2">
              {READY.flatMap((reason) => {
                const words = reasons.find((it) => it.reason === reason)?.texts[lang];
                if (!words) return [];
                return (
                  <button
                    key={reason}
                    type="button"
                    aria-pressed={text.includes(words)}
                    onClick={() => {
                      setText(text.includes(words) ? text.replace(words, '').trim() : `${text.trim()} ${words}`.trim());
                      setMissing(false);
                    }}
                    className="min-h-9 rounded-full bg-secondary px-3.5 text-[0.8125rem] font-medium text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-accent aria-pressed:bg-primary-soft aria-pressed:text-primary max-sm:min-h-10"
                  >
                    {t(`reason.photo.${reason}` as MessageKey)}
                  </button>
                );
              })}
            </div>
          )}
          {withNote && (
            <Field id={`${id}-note`} label={t('profiles.note')} optional={t('form.optional')}>
              {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={PROFILE_REVIEW_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />}
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={refuses ? 'destructive' : 'default'}>
              {t(refuses ? 'profiles.refuse' : 'profiles.needsChanges.send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
