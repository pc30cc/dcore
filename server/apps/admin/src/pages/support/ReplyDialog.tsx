import { SUPPORT_BODY_MAX, SUPPORT_REPLY_TITLE_MAX, textDirection, type AdminSupportReply, type Locale, type SupportCategory } from '@app/shared';
import { Trash2, TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { focusFirstInput } from '@/lib/dialogFocus';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { inDigitsOf, typedNumber } from '@/lib/appConfigForm';
import { formatPlain, languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { createSupportReply, deleteSupportReply, dropReply, isSupportCategory, replyLocales, storeReply, supportCategories, updateSupportReply } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';

interface ReplyForm {
  title: string;
  category: SupportCategory | null;
  sort: string;
  body: Record<Locale, string>;
}

const SORT = { min: -1_000, max: 1_000 };

function formOf(reply: AdminSupportReply | null, locale: Locale): ReplyForm {
  return {
    title: reply?.title ?? '',
    category: reply?.category ?? null,
    sort: formatPlain(reply?.sort ?? 0, locale),
    body: { fa: reply?.body.fa ?? '', en: reply?.body.en ?? '', tr: reply?.body.tr ?? '' },
  };
}

/** The texts that are written, trimmed (an empty language is left out). */
function bodyOf(form: ReplyForm): Partial<Record<Locale, string>> {
  return Object.fromEntries(replyLocales.flatMap((code) => (form.body[code].trim() ? [[code, form.body[code].trim()]] : [])));
}

/** A saved reply: its title, the category it is offered on, its place in the list and its text per language; read-only without `support.manage`. */
export function ReplyDialog({ reply, manager, onClose }: { reply: AdminSupportReply | null; manager: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [form, setForm] = useState<ReplyForm>(() => formOf(reply, locale));
  const [tab, setTab] = useState<Locale>(() => replyLocales.find((code) => reply?.body[code]) ?? 'fa');
  const [problems, setProblems] = useState<{ title?: boolean; sort?: boolean; body?: boolean }>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const readOnly = !manager;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || readOnly) return;
    const title = form.title.trim();
    const sortText = form.sort.trim();
    const sort = typedNumber(sortText.replace(/^[-−]/, ''));
    const signed = sort === null ? null : /^[-−]/.test(sortText) ? -sort : sort;
    const body = bodyOf(form);
    const found = { title: !title, sort: signed === null || signed < SORT.min || signed > SORT.max, body: Object.keys(body).length === 0 };
    setProblems(found);
    if (found.title || found.sort || found.body) {
      if (found.body && !found.title && !found.sort) setTab(replyLocales.find((code) => !form.body[code].trim()) ?? 'fa');
      return;
    }
    const full = { title, category: form.category, sort: signed!, body };
    // An edit sends only what changed (nothing changed: nothing is sent).
    const patch: Record<string, unknown> = {};
    if (reply) {
      if (full.title !== reply.title) patch['title'] = full.title;
      if (full.category !== reply.category) patch['category'] = full.category;
      if (full.sort !== reply.sort) patch['sort'] = full.sort;
      if (JSON.stringify(full.body) !== JSON.stringify(bodyOf(formOf(reply, 'en')))) patch['body'] = full.body;
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
    }
    setBusy(true);
    setNotice(null);
    try {
      const result = reply ? await updateSupportReply(reply.id, patch) : await createSupportReply(full);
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

  const title = reply === null ? t('supportReplies.add') : readOnly ? t('supportReplies.view') : t('supportReplies.edit');
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide className="max-h-[90dvh]" onOpenAutoFocus={focusFirstInput}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form className="grid min-w-0 gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <fieldset disabled={readOnly || busy} className="grid min-w-0 gap-5">
            <Field id={`${id}-title`} label={t('supportReplies.col.title')} error={problems.title ? t('form.required') : undefined}>
              {(control) => <Input {...control} dir="auto" maxLength={SUPPORT_REPLY_TITLE_MAX} value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} />}
            </Field>
            <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <Field id={`${id}-category`} label={t('supportReplies.col.category')}>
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
              <Field id={`${id}-sort`} label={t('supportReplies.col.order')} error={problems.sort ? t('supportSettings.range', SORT) : undefined}>
                {(control) => <Input {...control} inputMode="numeric" autoComplete="off" value={form.sort} onChange={(event) => setForm((current) => ({ ...current, sort: inDigitsOf(event.target.value, locale) }))} />}
              </Field>
            </div>
            <div className="grid gap-2">
              <span className="text-sm font-medium">{t('supportReplies.text')}</span>
              <Tabs value={tab} onValueChange={(value) => setTab(value as Locale)} className="gap-3">
                <TabsList aria-label={t('supportReplies.text')}>
                  {replyLocales.map((code) => (
                    <TabsTrigger key={code} value={code} className="gap-1.5">
                      {localeNames[code]}
                      {/* A dot on a language that is written. */}
                      <span className={cn('size-1.5 rounded-full', form.body[code].trim() ? 'bg-primary' : 'bg-transparent')} aria-hidden="true" />
                      {form.body[code].trim() && <span className="sr-only">{t('supportReplies.written')}</span>}
                    </TabsTrigger>
                  ))}
                </TabsList>
                {replyLocales.map((code) => (
                  <TabsContent key={code} value={code} className="grid gap-1.5">
                    <Textarea
                      id={`${id}-body-${code}`}
                      aria-label={t('supportReplies.textIn', { language: languageName(code, locale) })}
                      aria-invalid={problems.body}
                      aria-describedby={problems.body ? `${id}-body-error` : `${id}-body-hint`}
                      lang={code}
                      dir={textDirection(code)}
                      rows={7}
                      maxLength={SUPPORT_BODY_MAX}
                      value={form.body[code]}
                      onChange={(event) => setForm((current) => ({ ...current, body: { ...current.body, [code]: event.target.value } }))}
                      className="max-h-80 min-h-40"
                    />
                    <span className="text-end text-xs text-muted-foreground tabular-nums">{t('form.counter', { count: form.body[code].length, max: SUPPORT_BODY_MAX })}</span>
                  </TabsContent>
                ))}
              </Tabs>
              {problems.body ? (
                <p id={`${id}-body-error`} role="alert" className="text-sm text-destructive">
                  {t('supportReplies.needsText')}
                </p>
              ) : (
                <p id={`${id}-body-hint`} className="text-xs text-muted-foreground">
                  {t('supportReplies.placeholders', { token: '{name}' })}
                </p>
              )}
            </div>
          </fieldset>
          {notice && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={notice} />
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter className="sm:justify-between">
            {reply && manager ? (
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setDeleting(true)} disabled={busy}>
                <Trash2 aria-hidden="true" />
                {t('supportReplies.delete')}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                {readOnly ? t('common.close') : t('common.cancel')}
              </Button>
              {!readOnly && (
                <Button type="submit" disabled={busy}>
                  {busy ? t('common.saving') : t('form.save')}
                </Button>
              )}
            </div>
          </DialogFooter>
        </form>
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
