import { SUPPORT_BODY_MAX, SUPPORT_REPLY_TITLE_MAX, textDirection, type AdminSupportReply, type Locale, type SupportCategory } from '@app/shared';
import { Languages, Trash2, TriangleAlert, UserPlus } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { focusContent, focusFirstInput } from '@/lib/dialogFocus';
import { languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { answerLanguages, createSupportReply, deleteSupportReply, dropReply, fillName, isSupportCategory, NAME_TOKEN, nameMark, replyLocales, storeReply, supportCategories, updateSupportReply } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { SheetFooter, SheetForm } from '../users/Sheet';

interface ReplyForm {
  title: string;
  category: SupportCategory | null;
  body: Record<Locale, string>;
}

/** The counter shows in the last 400 characters of what a message may hold. */
const COUNTER_FROM = SUPPORT_BODY_MAX - 400;
const FIRST = answerLanguages[0] ?? 'fa';

const formOf = (reply: AdminSupportReply | null): ReplyForm => ({
  title: reply?.title ?? '',
  category: reply?.category ?? null,
  body: { fa: reply?.body.fa ?? '', en: reply?.body.en ?? '', tr: reply?.body.tr ?? '' },
});

/** The texts that are written, trimmed (an empty language is left out). */
function bodyOf(form: ReplyForm): Partial<Record<Locale, string>> {
  return Object.fromEntries(replyLocales.flatMap((code) => (form.body[code].trim() ? [[code, form.body[code].trim()]] : [])));
}

/** What an edit sends: only what is different now. */
function changes(reply: AdminSupportReply, form: ReplyForm): Record<string, unknown> {
  const title = form.title.trim();
  const body = bodyOf(form);
  return {
    ...(title === reply.title ? {} : { title }),
    ...(form.category === reply.category ? {} : { category: form.category }),
    ...(JSON.stringify(body) === JSON.stringify(bodyOf(formOf(reply))) ? {} : { body }),
  };
}

/**
 * A ready answer: the name on its button, its words, and the topic it is
 * offered on. The person's name is put in with a press, and under the words
 * stands how they will reach somebody. The other languages come when they
 * are asked for, or are written already. A new one goes to the end of the
 * list (`place`). To be read only without `support.manage`.
 */
export function ReplyDialog({ reply, place, manager, onClose }: { reply: AdminSupportReply | null; place: number; manager: boolean; onClose: () => void }) {
  const { t, dir, locale } = useI18n();
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [form, setForm] = useState<ReplyForm>(() => formOf(reply));
  const [language, setLanguage] = useState<Locale>(() => replyLocales.find((code) => reply?.body[code]) ?? FIRST);
  const [many, setMany] = useState(() => replyLocales.some((code) => code !== FIRST && reply?.body[code]));
  // The app's own languages, and any other this one is kept in.
  const languages = replyLocales.filter((code) => answerLanguages.includes(code) || reply?.body[code]);
  const [problems, setProblems] = useState<{ title?: boolean; body?: boolean }>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const readOnly = !manager;

  // The person's name is a mark in the panel's language while it is written, and one and the same token once it is kept.
  const mark = nameMark(t);
  const text = form.body[language];
  const shown = text.replaceAll(NAME_TOKEN, mark);
  function write(typed: string) {
    setProblems((current) => ({ ...current, body: false }));
    setForm((current) => ({ ...current, body: { ...current.body, [language]: typed.replaceAll(mark, NAME_TOKEN).slice(0, SUPPORT_BODY_MAX) } }));
  }

  /** The mark goes in at the cursor, a space on each side that touches a word. */
  function addName() {
    const field = area.current;
    const start = field?.selectionStart ?? shown.length;
    const end = field?.selectionEnd ?? shown.length;
    const before = shown.slice(0, start);
    const after = shown.slice(end);
    const put = `${/\S$/.test(before) ? ' ' : ''}${mark}${/^[\p{L}\p{N}]/u.test(after) ? ' ' : ''}`;
    write(before + put + after);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(start + put.length, start + put.length);
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || readOnly) return;
    const full = { title: form.title.trim(), category: form.category, body: bodyOf(form) };
    const found = { title: !full.title, body: Object.keys(full.body).length === 0 };
    setProblems(found);
    if (found.title || found.body) return document.getElementById(`${id}-${found.title ? 'title' : 'text'}`)?.focus();
    setBusy(true);
    setNotice(null);
    try {
      const result = reply ? await updateSupportReply(reply.id, changes(reply, form)) : await createSupportReply({ ...full, sort: place });
      storeReply(result.reply);
      showToast((t) => t('common.saved'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!reply) return;
    setBusy(true);
    try {
      await deleteSupportReply(reply.id);
      dropReply(reply.id);
      showToast((t) => t('supportReplies.deleted'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      setDeleting(false);
      setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  const sample = t('supportReplies.sample');
  const changed = reply === null ? form.title.trim() !== '' || Object.keys(bodyOf(form)).length > 0 : Object.keys(changes(reply, form)).length > 0;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      {/* One that is opened to be read does not bring a phone's keyboard with it. */}
      <DialogContent wide aria-describedby={undefined} className="max-h-[90dvh] outline-none" onOpenAutoFocus={reply === null ? focusFirstInput : focusContent}>
        <DialogHeader>
          <DialogTitle>{t(reply === null ? 'supportReplies.add' : readOnly ? 'supportReplies.view' : 'supportReplies.edit')}</DialogTitle>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
          <fieldset disabled={readOnly || busy} className="grid min-w-0 gap-5">
            <Field id={`${id}-title`} label={t('supportReplies.name')} hint={t('supportReplies.name.hint')} error={problems.title ? t('form.required') : undefined}>
              {(control) => (
                <Input
                  {...control}
                  dir="auto"
                  maxLength={SUPPORT_REPLY_TITLE_MAX}
                  value={form.title}
                  onChange={(event) => {
                    setProblems((current) => ({ ...current, title: false }));
                    setForm((current) => ({ ...current, title: event.target.value }));
                  }}
                />
              )}
            </Field>
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor={`${id}-text`}>{many ? t('supportReplies.textIn', { language: languageName(language, locale) }) : t('supportReplies.text')}</Label>
                {many && (
                  <Tabs value={language} onValueChange={(value) => setLanguage(value as Locale)} dir={dir}>
                    <TabsList aria-label={t('supportReplies.text')}>
                      {languages.map((code) => (
                        <TabsTrigger key={code} value={code} className="gap-1.5">
                          {localeNames[code]}
                          {/* A dot on a language that is written. */}
                          <span className={cn('size-1.5 rounded-full', form.body[code].trim() ? 'bg-primary' : 'bg-transparent')} aria-hidden="true" />
                          {form.body[code].trim() && <span className="sr-only">{t('supportReplies.written')}</span>}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                )}
              </div>
              <Textarea
                ref={area}
                id={`${id}-text`}
                aria-invalid={problems.body === true}
                aria-describedby={problems.body ? `${id}-text-error` : undefined}
                lang={language}
                dir={textDirection(language)}
                rows={6}
                value={shown}
                onChange={(event) => write(event.target.value)}
                className="max-h-72 min-h-36"
              />
              {problems.body && (
                <p id={`${id}-text-error`} role="alert" className="text-sm text-destructive">
                  {t('supportReplies.needsText')}
                </p>
              )}
              {!readOnly && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={addName}>
                    <UserPlus aria-hidden="true" />
                    {t('supportReplies.addName')}
                  </Button>
                  {!many && languages.length > 1 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setMany(true)}>
                      <Languages aria-hidden="true" />
                      {t('supportReplies.otherLanguage')}
                    </Button>
                  )}
                  {text.length > COUNTER_FROM && <span className="ms-auto text-xs text-muted-foreground tabular-nums">{t('form.counter', { count: text.length, max: SUPPORT_BODY_MAX })}</span>}
                </div>
              )}
              {text.includes(NAME_TOKEN) && (
                <figure className="mt-1 grid gap-1.5 rounded-xl bg-muted px-4 py-3">
                  <figcaption className="text-xs text-muted-foreground">{t('supportReplies.preview', { name: sample })}</figcaption>
                  <p lang={language} dir={textDirection(language)} className="max-h-40 overflow-y-auto text-sm leading-[1.8] break-words whitespace-pre-wrap">
                    {fillName(text, sample).trim()}
                  </p>
                </figure>
              )}
            </div>
            <Field id={`${id}-category`} label={t('supportReplies.category')}>
              {(control) => (
                <NativeSelect {...control} value={form.category ?? ''} onChange={(event) => setForm((current) => ({ ...current, category: isSupportCategory(event.target.value) ? event.target.value : null }))}>
                  <option value="">{t('supportReplies.anyCategory')}</option>
                  {supportCategories.map((code) => (
                    <option key={code} value={code}>
                      {t(`supportCategory.${code}`)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          </fieldset>
          {notice && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={notice} />
              </AlertDescription>
            </Alert>
          )}
          <SheetFooter className="sm:justify-between">
            {readOnly ? (
              <Button type="button" variant="outline" onClick={onClose}>
                {t('common.close')}
              </Button>
            ) : (
              <>
                {reply && (
                  <Button type="button" variant="ghost" className="text-destructive hover:text-destructive max-sm:w-12 max-sm:p-0" onClick={() => setDeleting(true)} disabled={busy}>
                    <Trash2 aria-hidden="true" />
                    <span className="max-sm:sr-only">{t('supportReplies.delete')}</span>
                  </Button>
                )}
                <Button type="submit" gradient size="lg" disabled={busy || !changed} className="ms-auto sm:min-w-32">
                  {busy ? t('common.saving') : t('settings.save')}
                </Button>
              </>
            )}
          </SheetFooter>
        </SheetForm>
        {deleting && reply && (
          <ConfirmDialog
            open
            onOpenChange={(open) => !open && !busy && setDeleting(false)}
            title={t('supportReplies.deleteTitle')}
            description={t('supportReplies.deleteBody', { title: reply.title })}
            confirmLabel={t('supportReplies.delete')}
            destructive
            busy={busy}
            onConfirm={() => void remove()}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
