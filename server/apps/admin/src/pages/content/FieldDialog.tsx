import { FIELD_LABEL_MAX, FIELD_OPTION_MAX, FIELD_OPTIONS_MAX, type AdminField, type FieldType } from '@app/shared';
import { ArrowDown, ArrowUp, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { focusFirstInput } from '@/lib/dialogFocus';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import {
  canFilter,
  contentKeys,
  countText,
  createField,
  fieldCreateBody,
  fieldFormInDigitsOf,
  fieldFormOf,
  fieldIssueOf,
  fieldKinds,
  fieldProblems,
  fieldReachesDecks,
  fieldUpdateBody,
  isChoice,
  isPlace,
  newOption,
  moved,
  reloadCatalogue,
  settleField,
  updateField,
  useFieldImpact,
  type FieldForm,
  type FieldIssue,
  type FieldList,
  type FieldPart,
  type FieldProblems,
  type FieldResult,
  type OptionForm,
} from '@/lib/content';
import { formatPlain } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { FormSection, LocalizedInputs, SwitchRow } from './CatalogParts';

/** What saving an edit asks first: turning the field off (its cost), making it private (one way), making it sensitive (deletes answers without the consent). */
type Confirm = { off: boolean; private: boolean; sensitive: boolean; body: Record<string, unknown> };

/**
 * A profile field: a new one (key and type chosen once) or an edit of one
 * (labels, options, range, rules, on). A reader sees it read-only. The
 * form keeps the rules the server holds (a short text is private, a filter
 * is public, a paid filter is a filter...), so a switch that cannot be on
 * is off and disabled; what the server refuses anyway is shown at its input.
 */
export function FieldDialog({ field, writer, onClose, onSaved }: { field: AdminField | null; writer: boolean; onClose: () => void; onSaved: (result: FieldResult) => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const plain = (n: number) => formatPlain(n, locale);
  const [base, setBase] = useState(field);
  const [form, setForm] = useState<FieldForm>(() => fieldFormOf(field, plain));
  useDigitsFollowLocale(locale, fieldFormInDigitsOf, setForm);
  const [problems, setProblems] = useState<FieldProblems>({});
  const [formProblem, setFormProblem] = useWording();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    // After a check found problems: the first input at fault is focused and brought into view.
    if (checked === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [checked]);
  const creating = base === null;
  const readOnly = !writer;
  const nameErrorId = `${id}-name-error`;

  const update = (patch: Partial<FieldForm>) => setForm((current) => settleField({ ...current, ...patch }));
  const clear = (...parts: FieldPart[]) =>
    setProblems((current) => {
      const next = { ...current };
      for (const part of parts) delete next[part];
      return next;
    });
  const say = (issue: FieldIssue | undefined) => (issue ? t(issue.key, issue.values) : undefined);

  function refused(problem: ApiError) {
    if (problem.code === 'conflict' && problem.reason === 'key_taken') setProblems({ key: { key: 'content.fields.error.keyTaken' } });
    else if (problem.code === 'conflict' && problem.reason === 'height_taken') setProblems({ height: { key: 'content.problem.heightTaken' } });
    else if (problem.code === 'field_invalid' && problem.errors.length > 0) {
      const found: FieldProblems = {};
      let general = false;
      for (const error of problem.errors) {
        const { part, issue } = fieldIssueOf(error.pointer ?? '', error.code);
        if (part === 'form') general = true;
        else found[part] ??= issue;
      }
      setProblems(found);
      if (general) setFormProblem((t, lang) => problemText(problem, t, lang));
    } else setFormProblem((t, lang) => problemText(problem, t, lang));
  }

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setFormProblem(null);
    try {
      const result = base ? await updateField(base.id, body) : await createField(body);
      onSaved(result);
    } catch (failure) {
      const problem = asApiError(failure);
      setConfirm(null);
      if (base && problem.code === 'conflict' && problem.reason === 'stale') {
        // Another admin saved first: their version is loaded into the form.
        showToast((t) => t('content.stale.field'), 'error', 6_000);
        await reloadCatalogue(contentKeys.fields);
        const fresh = queryClient.getQueryData<FieldList>(contentKeys.fields)?.items.find((item) => item.id === base.id);
        if (fresh) {
          setBase(fresh);
          setForm(fieldFormOf(fresh, plain));
          setProblems({});
        } else onClose();
      } else refused(problem);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || readOnly) return;
    const found = fieldProblems(form, creating);
    setProblems(found);
    setFormProblem(null);
    if (Object.keys(found).length > 0) {
      setChecked((n) => n + 1);
      return;
    }
    if (!base) {
      void send(fieldCreateBody(form));
      return;
    }
    const body = fieldUpdateBody(form, base);
    if (!body) {
      onClose();
      return;
    }
    const toOff = body['active'] === false;
    const toPrivate = body['public'] === false;
    const toSensitive = body['sensitive'] === true;
    if (toOff || toPrivate || toSensitive) setConfirm({ off: toOff, private: toPrivate, sensitive: toSensitive, body });
    else void send(body);
  }

  const title = creating ? t('content.fields.new') : readOnly ? t('content.fields.viewTitle') : t('content.fields.edit');
  const kindFixed = !creating;
  const privateFixed = base?.public === false;
  const sensitiveFixed = base?.sensitive === true;
  // An edit saves once something differs from the field as loaded; a new one is checked when saved.
  const unchanged = base !== null && fieldUpdateBody(form, base) === null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide className="max-h-[90dvh]" onOpenAutoFocus={focusFirstInput}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form ref={formRef} className="grid min-w-0 gap-5" onSubmit={submit} noValidate>
          {creating ? (
            <div className="grid gap-5">
              <Field id={`${id}-key`} label={t('content.fields.key')} hint={t('content.fields.fixed')} error={say(problems.key)}>
                {(control) => (
                  <Input
                    {...control}
                    dir="ltr"
                    className="font-mono"
                    maxLength={40}
                    value={form.key}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      update({ key: event.target.value.trim() });
                      clear('key');
                    }}
                  />
                )}
              </Field>
              <div className="grid gap-2">
                <span className="text-sm font-medium">{t('content.fields.kind')}</span>
                <Segmented<FieldType>
                  label={t('content.fields.kind')}
                  value={form.kind}
                  options={fieldKinds}
                  text={(kind) => t(`fieldKind.${kind}` as MessageKey)}
                  onChange={(kind) => {
                    // A new field's own default for the kind: a short text is private, any other is shown.
                    update({ kind, public: kind !== 'text', options: isChoice(kind) && form.options.length === 0 ? [newOption()] : form.options });
                    setProblems({});
                  }}
                  className="grid-flow-row grid-cols-3 sm:grid-flow-col sm:grid-cols-none"
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2.5">
              <code dir="ltr" className="rounded-md bg-card px-2 py-0.5 font-mono text-sm font-medium ring-1 ring-border ring-inset">
                {form.key}
              </code>
              <Badge variant="secondary">{t(`fieldKind.${form.kind}` as MessageKey)}</Badge>
              {kindFixed && <span className="ms-auto text-xs text-muted-foreground">{t('content.fields.fixed')}</span>}
            </div>
          )}

          <FormSection title={t('content.fields.section.name')}>
            <LocalizedInputs
              id={`${id}-name`}
              value={form.labels}
              max={FIELD_LABEL_MAX}
              readOnly={readOnly}
              invalid={Boolean(problems.labels)}
              describedBy={problems.labels ? nameErrorId : undefined}
              onChange={(labels) => {
                update({ labels });
                clear('labels');
              }}
            />
            {problems.labels && (
              <p id={nameErrorId} role="alert" className="text-sm text-destructive">
                {say(problems.labels)}
              </p>
            )}
          </FormSection>

          {isChoice(form.kind) && (
            <FormSection title={t('content.fields.section.options')}>
              <OptionList
                id={`${id}-option`}
                options={form.options}
                readOnly={readOnly}
                invalid={Boolean(problems.options)}
                onChange={(options) => {
                  update({ options });
                  clear('options');
                }}
              />
              {problems.options && (
                <p role="alert" className="text-sm text-destructive">
                  {say(problems.options)}
                </p>
              )}
              {!readOnly && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  disabled={form.options.length >= FIELD_OPTIONS_MAX}
                  onClick={() => {
                    update({ options: [...form.options, newOption()] });
                    clear('options');
                  }}
                >
                  <Plus aria-hidden="true" />
                  {t('content.fields.option.add')}
                </Button>
              )}
              {form.kind === 'multi' && (
                <Field id={`${id}-most`} label={t('content.fields.maxChoices')} error={say(problems.maxChoices)} className="w-40">
                  {(control) => (
                    <Input
                      {...control}
                      {...numberInput}
                      maxLength={3}
                      readOnly={readOnly}
                      value={form.maxChoices}
                      onChange={(event) => {
                        update({ maxChoices: event.target.value });
                        clear('maxChoices');
                      }}
                    />
                  )}
                </Field>
              )}
            </FormSection>
          )}

          {form.kind === 'number' && (
            <FormSection title={t('content.fields.section.range')}>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field id={`${id}-min`} label={t('content.fields.min')}>
                  {(control) => (
                    <Input
                      {...control}
                      {...numberInput}
                      maxLength={9}
                      readOnly={readOnly}
                      aria-invalid={Boolean(problems.range)}
                      aria-describedby={problems.range ? `${id}-range-error` : undefined}
                      value={form.min}
                      onChange={(event) => {
                        update({ min: event.target.value });
                        clear('range');
                      }}
                    />
                  )}
                </Field>
                <Field id={`${id}-max`} label={t('content.fields.max')}>
                  {(control) => (
                    <Input
                      {...control}
                      {...numberInput}
                      maxLength={9}
                      readOnly={readOnly}
                      aria-invalid={Boolean(problems.range)}
                      aria-describedby={problems.range ? `${id}-range-error` : undefined}
                      value={form.max}
                      onChange={(event) => {
                        update({ max: event.target.value });
                        clear('range');
                      }}
                    />
                  )}
                </Field>
                <Field id={`${id}-unit`} label={t('content.fields.unit')}>
                  {(control) => (
                    <NativeSelect {...control} disabled={readOnly} value={form.unit} onChange={(event) => update({ unit: event.target.value as FieldForm['unit'] })}>
                      <option value="">{t('content.fields.unit.none')}</option>
                      <option value="cm">{t('content.fields.unit.cm')}</option>
                    </NativeSelect>
                  )}
                </Field>
              </div>
              {problems.range && (
                <p id={`${id}-range-error`} role="alert" className="text-sm text-destructive">
                  {say(problems.range)}
                </p>
              )}
              <SwitchRow
                id={`${id}-height`}
                label={t('content.fields.rule.height')}
                checked={form.heightFilter}
                disabled={readOnly}
                error={say(problems.height)}
                onCheckedChange={(heightFilter) => {
                  update({ heightFilter });
                  clear('height', 'filterable');
                }}
              />
            </FormSection>
          )}

          <FormSection title={t('content.fields.section.rules')} className="gap-2.5 sm:grid-cols-2">
            <SwitchRow
              id={`${id}-public`}
              label={t('content.fields.rule.public')}
              hint={form.kind === 'text' ? t('content.problem.textPrivate') : privateFixed ? t('content.problem.privateFixed') : undefined}
              checked={form.public}
              disabled={readOnly || form.kind === 'text' || privateFixed}
              error={say(problems.public)}
              onCheckedChange={(value) => {
                update({ public: value });
                clear('public', 'filterable');
              }}
            />
            <SwitchRow
              id={`${id}-required`}
              label={t('content.fields.rule.required')}
              hint={form.sensitive || isPlace(form.kind) ? t('content.problem.requiredRule') : undefined}
              checked={form.required}
              disabled={readOnly || form.sensitive || isPlace(form.kind)}
              error={say(problems.required)}
              onCheckedChange={(required) => {
                update({ required });
                clear('required');
              }}
            />
            <SwitchRow
              id={`${id}-filter`}
              label={t('content.fields.rule.filter')}
              hint={!canFilter(form) ? t('content.problem.filterKind') : !form.public ? t('content.problem.filterPublic') : undefined}
              checked={form.filterable}
              disabled={readOnly || !form.public || !canFilter(form)}
              error={say(problems.filterable)}
              onCheckedChange={(filterable) => {
                // A field that becomes a filter is a paid one unless the switch below says otherwise (as the server does).
                update({ filterable, premiumFilter: filterable ? (base?.filterable ? base.premiumFilter : true) : false });
                clear('filterable', 'premium');
              }}
            />
            <SwitchRow
              id={`${id}-paid`}
              label={t('content.fields.rule.paid')}
              checked={form.premiumFilter}
              disabled={readOnly || !form.filterable}
              error={say(problems.premium)}
              onCheckedChange={(premiumFilter) => {
                update({ premiumFilter });
                clear('premium');
              }}
            />
            <SwitchRow
              id={`${id}-sensitive`}
              label={t('content.fields.rule.sensitive')}
              hint={sensitiveFixed ? t('content.problem.sensitiveFixed') : creating ? t('content.fields.rule.sensitiveHint') : t('content.fields.rule.oneWay')}
              checked={form.sensitive}
              disabled={readOnly || sensitiveFixed}
              error={say(problems.sensitive)}
              onCheckedChange={(sensitive) => {
                update({ sensitive });
                clear('sensitive', 'required', 'height');
              }}
            />
            <SwitchRow id={`${id}-active`} label={t('content.fields.rule.active')} checked={form.active} disabled={readOnly} onCheckedChange={(active) => update({ active })} />
          </FormSection>

          {formProblem && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={formProblem} />
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {readOnly ? t('common.close') : t('common.cancel')}
            </Button>
            {!readOnly && (
              <Button type="submit" disabled={busy || unchanged}>
                {busy ? t('common.saving') : creating ? t('content.fields.create') : t('form.save')}
              </Button>
            )}
          </DialogFooter>
        </form>
        {confirm && base && <SaveConfirm field={base} confirm={confirm} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void send(confirm.body)} />}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A choice field's options in their order: each in three languages, offered
 * or not, moved up or down. A saved option is never removed (it is turned
 * off, so the answers that hold it stay readable); one added in this form
 * can be.
 */
function OptionList({ id, options, readOnly, invalid, onChange }: { id: string; options: readonly OptionForm[]; readOnly: boolean; invalid: boolean; onChange: (options: OptionForm[]) => void }) {
  const { t, locale, dir } = useI18n();
  const set = (index: number, patch: Partial<OptionForm>) => onChange(options.map((option, i) => (i === index ? { ...option, ...patch } : option)));
  return (
    <ol className="grid gap-3">
      {options.map((option, index) => {
        const n = formatPlain(index + 1, locale);
        const offeredId = `${id}-${option.key}-offered`;
        return (
          <li key={option.key} className={cn('grid gap-2.5 rounded-xl border p-3', option.active ? 'bg-card' : 'bg-muted/60')}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className={cn('text-sm font-semibold', !option.active && 'text-muted-foreground')}>{t('content.fields.option.n', { n })}</span>
              <span className="flex items-center gap-2">
                <Switch
                  id={offeredId}
                  checked={option.active}
                  disabled={readOnly}
                  dir={dir}
                  aria-label={t('content.fields.option.offeredFor', { n })}
                  onCheckedChange={(active) => set(index, { active })}
                />
                <label htmlFor={offeredId} aria-hidden="true" className="text-xs text-muted-foreground">
                  {t('content.fields.option.offered')}
                </label>
              </span>
              {!readOnly && (
                <span className="ms-auto flex items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    disabled={index === 0}
                    onClick={() => onChange(moved(options, index, -1))}
                    aria-label={t('content.fields.option.up', { n })}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    disabled={index === options.length - 1}
                    onClick={() => onChange(moved(options, index, 1))}
                    aria-label={t('content.fields.option.down', { n })}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  {option.id === null && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      onClick={() => onChange(options.filter((_, i) => i !== index))}
                      aria-label={t('content.fields.option.remove', { n })}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </span>
              )}
            </div>
            <LocalizedInputs
              id={`${id}-${option.key}`}
              value={option.labels}
              max={FIELD_OPTION_MAX}
              readOnly={readOnly}
              invalid={invalid && !option.labels.fa.trim() && !option.labels.en.trim()}
              compact
              label={(language) => t('content.fields.option.label', { n, language })}
              onChange={(labels) => set(index, { labels })}
            />
          </li>
        );
      })}
    </ol>
  );
}

/** The question before an edit that turns the field off or cannot be taken back: off (its cost), private for good, or sensitive (answers without the consent deleted). */
function SaveConfirm({ field, confirm, busy, onCancel, onConfirm }: { field: AdminField; confirm: Confirm; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t, locale } = useI18n();
  const reaches = (confirm.private || confirm.off) && fieldReachesDecks(field);
  const impact = useFieldImpact(reaches || confirm.sensitive ? field.id : null);
  const counting = impact.isPending && impact.fetchStatus !== 'idle';
  const lines: string[] = [];
  if (confirm.off) lines.push(t('content.fields.off.body'));
  if (confirm.private) lines.push(t('content.fields.private.body'));
  if (impact.data && reaches) lines.push(t('content.cost', { count: countText(impact.data.listed, t, locale) }));
  if (confirm.sensitive && impact.data) {
    const without = impact.data.withoutConsent;
    lines.push(without.estimate && without.count === 0 ? t('content.fields.sensitive.bodyUncounted') : t('content.fields.sensitive.body', { count: countText(without, t, locale) }));
  }
  if (confirm.sensitive && impact.isError) lines.push(t('content.fields.sensitive.bodyUncounted'));
  if (counting) lines.push(t('content.counting'));
  const [title, label]: [MessageKey, MessageKey] =
    confirm.sensitive && confirm.private
      ? ['content.fields.both.title', 'content.fields.both.confirm']
      : confirm.sensitive
        ? ['content.fields.sensitive.title', 'content.fields.sensitive.confirm']
        : confirm.private
          ? ['content.fields.private.title', 'content.fields.private.confirm']
          : ['content.fields.off.title', 'content.fields.off.confirm'];
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onCancel()}
      title={t(title)}
      description={
        <>
          {lines.map((line) => (
            <span key={line} className={cn(line === t('content.counting') && 'text-muted-foreground')}>
              {line}
            </span>
          ))}
        </>
      }
      confirmLabel={t(label)}
      destructive={confirm.sensitive}
      busy={busy}
      confirmDisabled={counting}
      onConfirm={onConfirm}
    />
  );
}
