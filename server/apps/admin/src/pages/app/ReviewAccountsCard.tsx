import { REVIEW_ACCOUNT_LABEL_MAX, type AdminReviewAccount, type AdminReviewAccountList } from '@app/shared';
import { ClipboardCheck, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { appKeys, useReviewAccounts } from '@/lib/appSettings';
import { asciiDigits, formatDateTime, joinFacts } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { homePrefix } from '@/lib/market';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';

/** A code of `length` digits from the browser's random source. */
function randomCode(length: number): string {
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => String(value % 10)).join('');
}

/**
 * Whether `text` reads as a number that signs in (what the API's own check
 * takes: spaces, dashes, dots, brackets and Persian digits aside): an
 * international one, and in an app for Iran alone the way it is said there,
 * 0912… or 912….
 */
function phoneLooksValid(text: string): boolean {
  const compact = asciiDigits(text).replace(/[\s().-]/g, '');
  if (homePrefix === '+98') return /^(?:(?:\+|00)?98|0)?9[0-9]{9}$/.test(compact);
  const e164 = compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
  return /^\+[1-9][0-9]{7,14}$/.test(e164);
}

const numberProblem: MessageKey = homePrefix === null ? 'reviewAccounts.error.phone' : 'reviewAccounts.error.phoneHome';

type FieldName = 'phone' | 'code' | 'label';
type FieldErrors = Partial<Record<FieldName, Wording>>;

interface AddForm {
  phone: string;
  code: string;
  label: string;
}

/** The form's own checks (the API checks again). */
function addFormErrors(form: AddForm, codeLength: number): FieldErrors {
  const errors: FieldErrors = {};
  if (!phoneLooksValid(form.phone)) errors.phone = (t) => t(numberProblem);
  const code = asciiDigits(form.code.trim());
  if (!/^[0-9]+$/.test(code) || code.length !== codeLength) errors.code = (t) => t('reviewAccounts.error.code', { length: codeLength });
  const label = form.label.trim();
  if (label.length === 0 || label.length > REVIEW_ACCOUNT_LABEL_MAX) errors.label = (t) => t('reviewAccounts.error.label', { max: REVIEW_ACCOUNT_LABEL_MAX });
  return errors;
}

/** The API's refusal, at the field it names when it names one. */
function refusalErrors(failure: ApiError, codeLength: number): FieldErrors | null {
  if (failure.code === 'conflict' && failure.reason === 'phone_in_use') return { phone: (t) => t('reviewAccounts.error.phoneInUse') };
  const errors: FieldErrors = {};
  for (const issue of failure.errors) {
    const field = issue.pointer.replace(/^\//, '').split('/')[0];
    if (field === 'phone') errors.phone = issue.code === 'already_listed' ? (t) => t('reviewAccounts.error.listed') : (t) => t(numberProblem);
    else if (field === 'code') errors.code = (t) => t('reviewAccounts.error.code', { length: codeLength });
    else if (field === 'label') errors.label = (t) => t('reviewAccounts.error.label', { max: REVIEW_ACCOUNT_LABEL_MAX });
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/**
 * The review numbers, on the app settings page: numbers that sign in with
 * a fixed code and no SMS, their accounts test accounts. The list shows a
 * label, the number's last two digits and when it was added; the number and
 * the code are never read back. The add form fills in a random code of the
 * sign-in code's length (or takes one typed), shown in the form only: once
 * added, the form starts again with a new one. A removal is confirmed first.
 */
export function ReviewAccountsCard() {
  const { t } = useI18n();
  const accounts = useReviewAccounts();
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={ClipboardCheck} title={t('reviewAccounts.title')} />
      <CardBody className="grid gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">{t('reviewAccounts.intro')}</p>
        {accounts.isPending && <TableSkeleton rows={2} />}
        {accounts.isError && <LoadError error={accounts.error} onRetry={() => void accounts.refetch()} />}
        {accounts.data && <ReviewAccounts key={accounts.data.codeLength} view={accounts.data} />}
      </CardBody>
    </Card>
  );
}

function storeList(list: AdminReviewAccountList): void {
  queryClient.setQueryData(appKeys.reviewAccounts, list);
}

function ReviewAccounts({ view }: { view: AdminReviewAccountList }) {
  const { t, locale } = useI18n();
  const id = useId();
  const fresh = (): AddForm => ({ phone: '', code: randomCode(view.codeLength), label: '' });
  const [form, setForm] = useState<AddForm>(fresh);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useWording();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AdminReviewAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const full = view.items.length >= view.max;
  const nameOf = (item: AdminReviewAccount) => item.label ?? t('reviewAccounts.noLabel');

  function update(next: Partial<AddForm>) {
    setForm((held) => ({ ...held, ...next }));
    setErrors({});
    setNotice(null);
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (adding) return;
    const found = addFormErrors(form, view.codeLength);
    setErrors(found);
    setNotice(null);
    if (Object.keys(found).length > 0) return;
    setAdding(true);
    try {
      const body = { phone: form.phone.trim(), code: asciiDigits(form.code.trim()), label: form.label.trim() };
      storeList(await apiRequest<AdminReviewAccountList>('/v1/admin/review-accounts', { method: 'POST', body }));
      // The code is not kept anywhere: the form starts again with a new one.
      setForm(fresh());
      showToast((t) => t('reviewAccounts.added'));
    } catch (error) {
      const failure = asApiError(error);
      const at = refusalErrors(failure, view.codeLength);
      if (at) setErrors(at);
      else if (failure.code === 'conflict' && failure.reason === 'too_many') {
        setNotice((t) => t('reviewAccounts.max', { max: view.max }));
        void queryClient.invalidateQueries({ queryKey: appKeys.reviewAccounts });
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setAdding(false);
    }
  }

  async function remove(item: AdminReviewAccount) {
    if (busy) return;
    setBusy(true);
    try {
      storeList(await apiRequest<AdminReviewAccountList>(`/v1/admin/review-accounts/${item.id}`, { method: 'DELETE' }));
      showToast((t) => t('reviewAccounts.removed'));
      setRemoving(null);
    } catch (error) {
      const failure = asApiError(error);
      if (failure.status === 404) {
        void queryClient.invalidateQueries({ queryKey: appKeys.reviewAccounts });
        setRemoving(null);
      }
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {view.items.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-3.5 text-sm text-muted-foreground">{t('reviewAccounts.empty')}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {view.items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
              <div className="grid min-w-0 flex-1 gap-1">
                <span className="truncate text-sm font-semibold" dir="auto">
                  {nameOf(item)}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {joinFacts(
                    [item.tail ? t('reviewAccounts.tail', { tail: item.tail }) : '', item.addedAt ? t('reviewAccounts.addedAt', { time: formatDateTime(item.addedAt, locale) }) : ''].filter(Boolean),
                    locale,
                  )}
                </span>
              </div>
              <Button variant="outline" size="sm" onClick={() => setRemoving(item)}>
                <Trash2 aria-hidden="true" />
                {t('reviewAccounts.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form className="grid gap-4 rounded-xl border p-4" noValidate aria-labelledby={`${id}-add`} onSubmit={(event) => void add(event)}>
        <h3 id={`${id}-add`} className="text-sm font-semibold">
          {t('reviewAccounts.add.title')}
        </h3>
        <fieldset disabled={adding || full} className="grid min-w-0 gap-4 md:grid-cols-2 [&_[data-slot=label]]:leading-snug">
          <Field id={`${id}-phone`} label={t('reviewAccounts.phone')} hint={t(homePrefix === null ? 'reviewAccounts.phone.hint' : 'reviewAccounts.phone.hintHome')} error={errors.phone?.(t, locale)}>
            {(control) => <Input {...control} type="tel" dir="ltr" autoComplete="off" spellCheck={false} value={form.phone} onChange={(event) => update({ phone: event.target.value })} />}
          </Field>
          <Field id={`${id}-label`} label={t('reviewAccounts.label')} hint={t('reviewAccounts.label.hint')} error={errors.label?.(t, locale)}>
            {(control) => <Input {...control} dir="auto" autoComplete="off" maxLength={REVIEW_ACCOUNT_LABEL_MAX} value={form.label} onChange={(event) => update({ label: event.target.value })} />}
          </Field>
          <Field id={`${id}-code`} label={t('reviewAccounts.code')} hint={t('reviewAccounts.code.hint', { length: view.codeLength })} error={errors.code?.(t, locale)} className="md:col-span-2">
            {(control) => (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  {...control}
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={view.codeLength}
                  className="w-36 font-mono tracking-widest tabular-nums"
                  value={form.code}
                  onChange={(event) => update({ code: event.target.value })}
                />
                <Button type="button" variant="ghost" size="sm" onClick={() => update({ code: randomCode(view.codeLength) })}>
                  <RefreshCw aria-hidden="true" />
                  {t('reviewAccounts.code.new')}
                </Button>
              </div>
            )}
          </Field>
        </fieldset>
        {notice && (
          <p role="alert" className="text-sm text-destructive">
            <Worded text={notice} />
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={adding || full}>
            <Plus aria-hidden="true" />
            {t('reviewAccounts.add')}
          </Button>
          {full && <span className="text-xs text-muted-foreground">{t('reviewAccounts.max', { max: view.max })}</span>}
        </div>
      </form>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && !busy && setRemoving(null)}
        title={removing ? t('reviewAccounts.remove.title', { label: nameOf(removing) }) : ''}
        description={<p>{t('reviewAccounts.remove.body')}</p>}
        confirmLabel={t('reviewAccounts.remove')}
        destructive
        busy={busy}
        onConfirm={() => removing && void remove(removing)}
      />
    </>
  );
}
