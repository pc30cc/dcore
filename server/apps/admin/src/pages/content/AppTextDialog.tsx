import type { AdminAppText, AppStore, Locale } from '@app/shared';
import { ChevronDown, Eye, Lock, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { brand } from '@/lib/brand';
import {
  dirOf,
  previewParts,
  resetText,
  setText,
  storeText,
  storeToWriteFor,
  textIssue,
  textIssueKey,
  textKindOf,
  useTextHistory,
  variantDefault,
  variantKey,
  variantOverride,
  variantsOf,
  writable,
  type TextChange,
  type TextVariant,
} from '@/lib/content';
import { formatDateTime, joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { Counter } from './CatalogParts';
import { TextBadges, TextValue } from './TextParts';

/**
 * One text in one language: its default, the text written here (for every
 * build, or for one store's build where the text names that store), a
 * preview with the app's name filled in and the parts the app fills shown
 * as chips, and its history. A locked text (consent, legal, deletion,
 * payment) keeps its wording; a reader sees everything and changes nothing.
 */
export function AppTextDialog({ text: initial, textLocale, writer, onClose }: { text: AdminAppText; textLocale: Locale; writer: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [text, setTextState] = useState(initial);
  const variants = variantsOf(text);
  const [variant, setVariant] = useState<TextVariant>(() => variants.find((v) => v !== 'all' && text.storeOverrides[v]) ?? 'all');
  const current = variantOverride(text, variant);
  const fallback = variantDefault(text, variant);
  const [value, setValue] = useState(current?.value ?? '');
  const [serverIssue, setServerIssue] = useState<MessageKey | null>(null);
  const [problem, setProblem] = useWording();
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [history, setHistory] = useState(false);
  const canWrite = writer && writable(text);
  const dir = dirOf(textLocale);
  const issue = value === '' ? null : textIssue(text, variant, value);
  const forStore = issue === 'store_named' && variant === 'all' ? storeToWriteFor(text, value) : null;
  const unchanged = value === (current?.value ?? '');
  const shownIssue = serverIssue ?? (issue && issue !== 'empty' ? textIssueKey(issue) : null);

  function choose(next: TextVariant) {
    setVariant(next);
    setValue(variantOverride(text, next)?.value ?? '');
    setServerIssue(null);
    setProblem(null);
  }

  async function save() {
    if (busy || issue !== null || unchanged || !value.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await setText(textLocale, variantKey(text, variant), value);
      storeText(textLocale, result.text);
      savedToast(result.sideEffects, 'content.texts.saved');
      onClose();
    } catch (failure) {
      const refused = asApiError(failure);
      const code = refused.code === 'field_invalid' ? refused.errors[0]?.code : undefined;
      if (code) setServerIssue(textIssueKey(code));
      else setProblem((t, lang) => problemText(refused, t, lang));
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    try {
      await resetText(textLocale, variantKey(text, variant));
      const storeOverrides = { ...text.storeOverrides };
      if (variant !== 'all') delete storeOverrides[variant];
      const next: AdminAppText = { ...text, override: variant === 'all' ? null : text.override, storeOverrides };
      storeText(textLocale, next);
      showToast((t) => t('content.texts.resetDone'));
      setResetting(false);
      onClose();
    } catch (failure) {
      const refused = asApiError(failure);
      setResetting(false);
      setProblem((t, lang) => problemText(refused, t, lang));

      if (refused.code === 'not_found') {
        // Already back to the default (another admin reset it).
        const storeOverrides = { ...text.storeOverrides };
        if (variant !== 'all') delete storeOverrides[variant];
        setTextState({ ...text, override: variant === 'all' ? null : text.override, storeOverrides });
      }
    } finally {
      setBusy(false);
    }
  }

  function switchTo(store: AppStore) {
    // The text names this store: it is written for that store's build alone, as typed.
    const typed = value;
    setVariant(store);
    setValue(typed);
    setServerIssue(null);
  }

  const variantName = (v: TextVariant) => (v === 'all' ? t('content.texts.variant.all') : t(`store.${v}` as MessageKey));

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide className="max-h-[90dvh]">
        <DialogHeader>
          <DialogTitle className="min-w-0 truncate">
            <code dir="ltr" className="font-mono text-base font-semibold">
              {text.key}
            </code>
          </DialogTitle>
          <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
            <span>{joinFacts([localeNames[textLocale], t(`textGroup.${text.group}` as MessageKey)], locale)}</span>
            <TextBadges text={text} />
          </div>
        </DialogHeader>

        {text.locked && (
          <Alert>
            <Lock aria-hidden="true" />
            <AlertDescription>{t('content.problem.locked')}</AlertDescription>
          </Alert>
        )}

        {variants.length > 1 && (
          <div className="grid gap-2">
            <span className={PART}>{t('content.texts.variant')}</span>
            <Segmented<TextVariant> label={t('content.texts.variant')} value={variant} options={variants} text={variantName} onChange={choose} />
          </div>
        )}

        {fallback !== null && (
          <div className="grid gap-2">
            <div className="flex min-h-8 items-center justify-between gap-2">
              <span className={PART}>{t('content.texts.default')}</span>
              {canWrite && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setValue(fallback)} disabled={busy}>
                  {t('content.texts.useDefault')}
                </Button>
              )}
            </div>
            <p lang={textLocale} dir={dir} className="rounded-lg border bg-muted/60 px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-secondary-foreground">
              <TextValue value={fallback} kind={textKindOf(text)} />
            </p>
          </div>
        )}

        {canWrite ? (
          <div className="grid gap-2">
            <Label htmlFor={`${id}-value`} className={PART}>
              {t('content.texts.value')}
            </Label>
            <Textarea
              id={`${id}-value`}
              lang={textLocale}
              dir={dir}
              rows={3}
              value={value}
              maxLength={text.max}
              aria-invalid={shownIssue !== null}
              aria-describedby={shownIssue ? `${id}-issue` : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setServerIssue(null);
              }}
            />
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="grid gap-1">
                {shownIssue && (
                  <p id={`${id}-issue`} className="text-sm text-destructive">
                    {t(shownIssue)}
                  </p>
                )}
                {forStore && (
                  <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => switchTo(forStore)}>
                    {t('content.texts.writeFor', { store: t(`store.${forStore}` as MessageKey) })}
                  </Button>
                )}
              </div>
              <Counter value={value} max={text.max} />
            </div>
          </div>
        ) : (
          current && (
            <div className="grid gap-2">
              <span className={PART}>{t('content.texts.col.text')}</span>
              <p lang={textLocale} dir={dir} className="rounded-lg border border-primary-line bg-primary-soft px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
                <TextValue value={current.value} kind={textKindOf(text)} />
              </p>
            </div>
          )
        )}

        {text.placeholders.length > 0 && (
          <div className="grid gap-2">
            <span className={PART}>{t('content.texts.keep')}</span>
            <span className="flex flex-wrap gap-1.5">
              {text.placeholders.map((part) => (
                <code key={part} dir="ltr" className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-secondary-foreground ring-1 ring-border ring-inset">
                  {part}
                </code>
              ))}
            </span>
          </div>
        )}

        {canWrite && <Preview value={value || current?.value || fallback || ''} kind={textKindOf(text)} textLocale={textLocale} />}

        {problem && (
          <Alert variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              <Worded text={problem} />
            </AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 border-t pt-3">
          <Button type="button" variant="ghost" size="sm" className="-ms-1 w-fit gap-1.5 px-1.5" aria-expanded={history} aria-controls={`${id}-history`} onClick={() => setHistory((open) => !open)}>
            <ChevronDown aria-hidden="true" className={cn('transition-transform', history && 'rotate-180')} />
            {t('content.texts.history')}
          </Button>
          {history && (
            <div id={`${id}-history`}>
              <History textLocale={textLocale} textKey={variantKey(text, variant)} kind={textKindOf(text)} />
            </div>
          )}
        </div>

        <DialogFooter>
          {writer && current && (
            <Button type="button" variant="outline" className="sm:me-auto" onClick={() => setResetting(true)} disabled={busy}>
              {t('content.texts.reset')}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {canWrite ? t('common.cancel') : t('common.close')}
          </Button>
          {canWrite && (
            <Button type="button" onClick={() => void save()} disabled={busy || unchanged || !value.trim() || issue !== null || serverIssue !== null}>
              {busy ? t('common.saving') : t('form.save')}
            </Button>
          )}
        </DialogFooter>
        <ConfirmDialog
          open={resetting}
          onOpenChange={(open) => !open && !busy && setResetting(false)}
          title={t('content.texts.reset.title')}
          description={<span>{t('content.texts.reset.body')}</span>}
          confirmLabel={t('content.texts.reset')}
          busy={busy}
          onConfirm={() => void reset()}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A part's label in the dialog (default, new text, preview, history): small, semibold, in the secondary ink. */
const PART = 'text-[0.8125rem] font-semibold text-secondary-foreground';

/** The text as the app shows it: the app's name filled in; what the app fills (a name, a count) as chips. */
function Preview({ value, kind, textLocale }: { value: string; kind: 'android' | 'template'; textLocale: Locale }) {
  const { t } = useI18n();
  // Only where the app fills something in: a plain text reads the same as typed.
  const fills = value.includes('{appName}') || previewParts(value, brand.appName, kind).some((part) => part.kind === 'slot');
  if (!value.trim() || !fills) return null;
  return (
    <div className="grid gap-2">
      <span className={`flex items-center gap-1.5 ${PART}`}>
        <Eye className="size-3.5" aria-hidden="true" />
        {t('content.texts.preview')}
      </span>
      <p lang={textLocale} dir={dirOf(textLocale)} className="rounded-lg border border-dashed border-primary-line px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
        <TextValue value={value} kind={kind} appName={brand.appName} />
      </p>
    </div>
  );
}

/** A text's changes, newest first, read when opened: when, who, what it was and what it became. */
function History({ textLocale, textKey, kind }: { textLocale: Locale; textKey: string; kind: 'android' | 'template' }) {
  const { t, locale } = useI18n();
  const history = useTextHistory(textLocale, textKey, true);
  const rows = history.data?.pages.flatMap((page) => page.items) ?? [];
  if (history.isPending) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  if (history.isError && rows.length === 0) {
    return (
      <p className="text-sm text-destructive">
        <Worded text={(t, lang) => problemText(asApiError(history.error), t, lang)} />
      </p>
    );
  }
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t('content.texts.history.empty')}</p>;
  return (
    <div className="grid gap-3">
      <ol className="grid gap-3">
        {rows.map((row) => (
          <HistoryRow key={row.id} row={row} textLocale={textLocale} locale={locale} kind={kind} />
        ))}
      </ol>
      {history.hasNextPage && (
        <Button variant="outline" size="sm" className="w-fit" onClick={() => void history.fetchNextPage()} disabled={history.isFetchingNextPage}>
          {t('content.texts.history.older')}
        </Button>
      )}
    </div>
  );
}

function HistoryRow({ row, textLocale, locale, kind }: { row: TextChange; textLocale: Locale; locale: Locale; kind: 'android' | 'template' }) {
  const { t } = useI18n();
  // Each value is a block in the panel's direction (under its own label); the text itself runs in its language's direction inside it.
  const value = (text: string | null) =>
    text === null ? (
      <p className="text-sm text-muted-foreground">{t('content.texts.default')}</p>
    ) : (
      <p className="text-sm whitespace-pre-wrap">
        <bdi lang={textLocale} dir={dirOf(textLocale)}>
          <TextValue value={text} kind={kind} />
        </bdi>
      </p>
    );
  return (
    <li className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/60 px-3.5 py-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{formatDateTime(row.at, locale)}</span>
        {row.admin && <bdi className="font-medium text-secondary-foreground">{row.admin.displayName}</bdi>}
        {row.action === 'app_text.reset' && (
          <Badge variant="secondary" className="ms-auto">
            {t('content.texts.history.reset')}
          </Badge>
        )}
      </div>
      <div className="grid gap-2 px-3.5 py-3 sm:grid-cols-2 sm:gap-0">
        <div className="grid content-start gap-1 sm:pe-3">
          <span className="text-xs text-muted-foreground">{t('content.texts.history.before')}</span>
          {value(row.before)}
        </div>
        <div className="grid content-start gap-1 border-t pt-2 sm:border-s sm:border-t-0 sm:ps-3 sm:pt-0">
          <span className="text-xs text-muted-foreground">{t('content.texts.history.after')}</span>
          {value(row.after)}
        </div>
      </div>
    </li>
  );
}
