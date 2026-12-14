import { DECK_BOUNDS, type AdminDeckSettings, type DeckWeightKey, type Locale } from '@app/shared';
import { ArrowLeft, ArrowRight, FlaskConical, Heart, Lock, Plus, RefreshCw, RotateCcw, Save, Scale, TriangleAlert, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { inDigitsOf, numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { digitsTyped } from '@/lib/campaigns';
import {
  decimalText,
  deckChanges,
  deckFormOf,
  deckKeys,
  deckSaved,
  deckServerProblems,
  deckValues,
  deckWeightKeys,
  redigitDeck,
  saveDeckSettings,
  useDeckSettings,
  weightsText,
  type DeckField,
  type DeckForm,
  type DeckProblems,
  type Weights,
} from '@/lib/deck';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { PendingPage } from '../app/PendingPage';
import { DeckPreviewCard } from './DeckPreview';

/**
 * `/growth/deck`: how decks are built. The ten weights of a card's score,
 * the trial's weights (for the people the `deck.trial` flag is on for), how
 * a deck is refilled, when passed people come back and the prior of the like
 * rates (how many decisions count as much as everyone's rate); and the deck
 * of one person under the current and the proposed weights (with
 * `users.read`).
 * Readers see the values; `config.write` saves them, after a confirmation.
 */
export function DeckPage() {
  const { t } = useI18n();
  const settings = useDeckSettings();
  if (settings.isPending || settings.isError) return <PendingPage title={t('deck.title')} description="" width="max-w-6xl" query={settings} rows={8} />;
  return <DeckEditor key={settings.data.version} settings={settings.data} />;
}

function DeckEditor({ settings }: { settings: AdminDeckSettings }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'config.write');
  const viewer = can(me, 'users.read');
  const [initial, setInitial] = useState(() => deckFormOf(settings, locale));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, redigitDeck, setInitial, setForm);
  const [problems, setProblems] = useState<DeckProblems>({});
  const [notice, setNotice] = useWording();
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFieldSetElement>(null);
  const [refused, setRefused] = useState(0);
  useEffect(() => {
    // After a save the check or the API refused: the first field at fault is focused and brought into view.
    if (refused === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [refused]);
  const dirty = !deckSaved(form, settings);
  const set = (patch: Partial<DeckForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const err = (field: DeckField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);
  const checked = deckValues(form);
  const changes = 'values' in checked ? deckChanges(checked.values, settings) : [];

  function ask() {
    if ('problems' in checked) {
      setProblems(checked.problems);
      setRefused((n) => n + 1);
      return;
    }
    setProblems({});
    setConfirm(true);
  }

  async function save() {
    if (!('values' in checked)) return;
    setSaving(true);
    try {
      const saved = await saveDeckSettings({ baseVersion: settings.version, ...checked.values });
      queryClient.setQueryData(deckKeys.settings, saved);
      showToast((t) => t('deck.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('deck.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: deckKeys.settings });
      } else if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const placed = deckServerProblems(failure.errors);
        setProblems(placed.problems);
        setRefused((n) => n + 1);
        if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
      setConfirm(false);
    }
  }

  const proposed = 'values' in checked ? checked.values.weights : null;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('deck.title')}
        actions={
          !writer && (
            <Badge variant="muted">
              <Lock aria-hidden="true" />
              {t('settings.readOnlyBadge')}
            </Badge>
          )
        }
      />
      <fieldset ref={formRef} disabled={!writer || saving} className="grid min-w-0 gap-6">
        <Card className="gap-0 py-0">
          <CardHead
            icon={Scale}
            tone="violet"
            title={t('deck.weights')}
            actions={
              writer && (
                <Button type="button" variant="ghost" size="sm" onClick={() => set({ weights: weightsText(settings.defaults.weights, locale) })}>
                  <RotateCcw aria-hidden="true" />
                  {t('deck.reset')}
                </Button>
              )
            }
          />
          <CardBody>
            <WeightRows id="weights" values={form.weights} defaults={settings.defaults.weights} onChange={(weights) => set({ weights })} problem={(key) => err(`weights.${key}`)} />
          </CardBody>
        </Card>

        <Card className="gap-0 py-0">
          <CardHead
            icon={FlaskConical}
            tone="pink"
            title={t('deck.trial')}
            actions={<Switch checked={form.trialOn} onCheckedChange={(trialOn) => set({ trialOn, ...(trialOn && !settings.trialWeights ? { trial: form.weights } : {}) })} aria-label={t('deck.trial.use')} />}
          />
          <CardBody className="grid gap-4">
            <TrialFlagLine settings={settings} />
            {form.trialOn && <WeightRows id="trial" values={form.trial} defaults={settings.defaults.weights} onChange={(trial) => set({ trial })} problem={(key) => err(`trial.${key}`)} />}
          </CardBody>
        </Card>

        <RefillCard form={form} set={set} err={err} locale={locale} />

        <Card className="gap-0 py-0">
          <CardHead icon={Heart} tone="red" title={t('deck.rates')} />
          <CardBody className="grid gap-5 sm:grid-cols-2 [&_label]:leading-snug">
            <Field id="deck-qualityPrior" label={t('deck.qualityPrior')} hint={t('deck.qualityPriorHint')} error={err('qualityPrior')}>
              {(control) => <Input {...control} {...numberInput} value={form.qualityPrior} onChange={(event) => set({ qualityPrior: digitsTyped(event.target.value, locale) })} />}
            </Field>
          </CardBody>
        </Card>
      </fieldset>

      {viewer && <DeckPreviewCard proposed={proposed} saved={settings.weights} />}

      {writer && (
        <div className="sticky bottom-0 z-20 -mx-4 border-t bg-background/90 px-4 py-3 shadow-[0_-10px_24px_-18px_rgb(17_17_20/0.25)] backdrop-blur lg:-mx-8 lg:px-8">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1 text-sm" aria-live="polite">
              {notice ? (
                <span className="flex items-center gap-2 text-destructive">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <Worded text={notice} />
                </span>
              ) : (
                <span className="hidden text-muted-foreground sm:inline">{dirty ? t('form.unsaved') : t('form.noChanges')}</span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              disabled={!dirty || saving}
              onClick={() => {
                setForm(initial);
                setProblems({});
                setNotice(null);
              }}
            >
              {t('form.discard')}
            </Button>
            <Button type="button" variant={dirty ? 'default' : 'outline'} gradient={dirty} disabled={!dirty || saving} onClick={ask}>
              <Save aria-hidden="true" />
              {saving ? t('common.saving') : t('form.save')}
            </Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={(shown) => !shown && !saving && setConfirm(false)}
        title={t('deck.confirm.title')}
        description={t('deck.confirm.body', { parts: changes.map((part) => t(`deck.part.${part}`)).join(locale === 'fa' ? '، ' : ', ') })}
        confirmLabel={t('form.save')}
        busy={saving}
        onConfirm={() => void save()}
      />
    </div>
  );
}

/** The trial's flag as it stands, with a way to it. */
function TrialFlagLine({ settings }: { settings: AdminDeckSettings }) {
  const { t, dir } = useI18n();
  const flag = settings.trialFlag;
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <code dir="ltr" className="font-mono text-[0.8125rem]">
        {flag.key}
      </code>
      {flag.exists ? (
        <Badge variant={flag.enabled ? 'success' : 'muted'} dot>
          {flag.enabled ? t('deck.trial.flagOn', { percent: flag.percent }) : t('flags.state.off')}
        </Badge>
      ) : (
        <Badge variant="muted">{t('flags.notCreated')}</Badge>
      )}
      <Link to="/growth/flags" className="ms-auto inline-flex items-center gap-1 rounded-sm text-[0.8125rem] font-medium text-primary hover:underline">
        {t('nav.flags')}
        <Arrow className="size-3.5" aria-hidden="true" />
      </Link>
    </div>
  );
}

/** The ten weights: a label, the default under it, and the number. */
function WeightRows({
  id: idPrefix,
  values,
  defaults,
  onChange,
  problem,
}: {
  id: string;
  values: Weights;
  defaults: Readonly<Record<DeckWeightKey, number>>;
  onChange: (values: Weights) => void;
  problem: (key: DeckWeightKey) => string | undefined;
}) {
  const { t, locale } = useI18n();
  return (
    <ul className="grid gap-x-8 lg:grid-cols-2">
      {deckWeightKeys.map((key) => {
        const id = `${idPrefix}-${key}`;
        const error = problem(key);
        return (
          <li key={key} className="grid gap-1 border-b py-3 last:border-b-0 lg:[&:nth-last-child(2)]:border-b-0">
            {/* The input sits right after its own label (on a wide screen the label keeps a fixed width), never at the far end next to the other column. */}
            <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-3 lg:grid-cols-[minmax(0,13rem)_5rem] lg:justify-start">
              <label htmlFor={id} className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium">{t(`deck.weight.${key}`)}</span>
                <span className="text-xs text-muted-foreground">{t('deck.weight.default', { value: decimalText(defaults[key], locale) })}</span>
              </label>
              <Input
                id={id}
                {...numberInput}
                inputMode="decimal"
                className="w-20 text-center"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${id}-error` : undefined}
                value={values[key]}
                onChange={(event) => onChange({ ...values, [key]: event.target.value })}
              />
            </div>
            {error && (
              <p id={`${id}-error`} className="text-sm text-destructive">
                {error}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The refill's numbers, in their order, with their labels. */
const REFILL_FIELDS: readonly (readonly ['queueSize' | 'refillBelow' | 'fetchLimit' | 'maxIdleDays' | 'passReturnDays', MessageKey])[] = [
  ['queueSize', 'deck.refill.queueSize'],
  ['refillBelow', 'deck.refill.refillBelow'],
  ['fetchLimit', 'deck.refill.fetchLimit'],
  ['maxIdleDays', 'deck.refill.maxIdleDays'],
  ['passReturnDays', 'deck.passReturn'],
];

function RefillCard({ form, set, err, locale }: { form: DeckForm; set: (patch: Partial<DeckForm>) => void; err: (field: DeckField) => string | undefined; locale: Locale }) {
  const { t } = useI18n();
  const [step, setStep] = useState('');
  const number = (field: 'queueSize' | 'refillBelow' | 'fetchLimit' | 'maxIdleDays' | 'passReturnDays', label: string) => (
    <Field id={`deck-${field}`} label={label} error={err(field)}>
      {(control) => <Input {...control} {...numberInput} value={form[field]} onChange={(event) => set({ [field]: digitsTyped(event.target.value, locale) })} />}
    </Field>
  );
  const addStep = () => {
    if (step.trim() === '') return;
    set({ idleSteps: [...form.idleSteps, step] });
    setStep('');
  };
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={RefreshCw} tone="blue" title={t('deck.refill')} />
      <CardBody className="grid gap-5">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 [&_label]:leading-snug">
          {REFILL_FIELDS.map(([field, label]) => (
            <Fragment key={field}>{number(field, t(label))}</Fragment>
          ))}
        </div>
        <div className="grid gap-2 border-t pt-5">
          <span id="deck-steps" className="text-sm font-medium">
            {t('deck.refill.idleSteps')}
          </span>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="deck-steps">
            {form.idleSteps.map((value, index) => (
              <Badge key={`${index}-${value}`} variant="secondary" className={cn('gap-1 pe-1 tabular-nums', err('idleSteps') && 'bg-destructive-soft text-destructive')}>
                {inDigitsOf(value, locale)}
                <button
                  type="button"
                  className="grid size-4 place-items-center rounded-full hover:bg-foreground/10 disabled:hidden"
                  aria-label={t('deck.refill.removeStep', { value })}
                  onClick={() => set({ idleSteps: form.idleSteps.filter((_, i) => i !== index) })}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            ))}
            {form.idleSteps.length < DECK_BOUNDS.idleStepsMax && (
              <span className="flex items-center gap-1.5">
                <Input
                  {...numberInput}
                  aria-label={t('deck.refill.addStep')}
                  className="h-8 w-20"
                  value={step}
                  onChange={(event) => setStep(digitsTyped(event.target.value, locale))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addStep();
                    }
                  }}
                />
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={addStep} disabled={step.trim() === ''} aria-label={t('deck.refill.addStep')}>
                  <Plus aria-hidden="true" />
                </Button>
              </span>
            )}
          </div>
          {err('idleSteps') && <p className="text-sm text-destructive">{err('idleSteps')}</p>}
        </div>
        <div className="grid gap-5 border-t pt-5 sm:grid-cols-2 [&_label]:leading-snug">
          <Field id="deck-likerChance" label={t('deck.refill.likerChance')} hint={t('deck.refill.likerChanceHint')} error={err('likerChance')}>
            {(control) => <Input {...control} {...numberInput} value={form.likerPercent} onChange={(event) => set({ likerPercent: digitsTyped(event.target.value, locale) })} />}
          </Field>
          <Field id="deck-dailyShowCap" label={t('deck.refill.dailyShowCap')} hint={t('deck.refill.dailyShowCapHint')} error={err('dailyShowCap')}>
            {(control) => <Input {...control} {...numberInput} value={form.dailyShowCap} onChange={(event) => set({ dailyShowCap: digitsTyped(event.target.value, locale) })} />}
          </Field>
        </div>
      </CardBody>
    </Card>
  );
}
