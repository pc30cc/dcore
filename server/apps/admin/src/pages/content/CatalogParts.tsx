import type { LocalizedTexts } from '@app/shared';
import { ArrowDown, ArrowUp, Eye, MoreHorizontal, Pencil, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { contentLocales, dirOf, lengthOf, moved, type TextsForm } from '@/lib/content';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { cn } from '@/lib/utils';

/**
 * Pieces the field and prompt pages share: a row's switch and menu, the
 * language chips, a count of the planner's, the texts in three languages,
 * the switches of a form and the order dialog.
 */

/** A row's on/off: a switch for a writer, the state in words for a reader. */
export function ActiveCell({ active, writer, busy, label, onChange }: { active: boolean; writer: boolean; busy: boolean; label: string; onChange: (active: boolean) => void }) {
  const { t, dir } = useI18n();
  if (!writer) {
    return (
      <Badge variant={active ? 'success' : 'muted'} dot>
        {active ? t('content.state.on') : t('content.state.off')}
      </Badge>
    );
  }
  return <Switch checked={active} disabled={busy} onCheckedChange={onChange} aria-label={label} dir={dir} />;
}

/**
 * A row's menu: Edit for a writer, View for a reader. The dialog it opens
 * keeps the focus it gives its first input: the menu, closing after it,
 * does not take the focus back to its button (the dialog's focus trap would
 * pull it back with the input's text selected).
 */
export function RowMenu({ writer, label, onOpen }: { writer: boolean; label: string; onOpen: () => void }) {
  const { t, dir } = useI18n();
  const opened = useRef(false);
  return (
    <DropdownMenu dir={dir}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground" aria-label={label}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!opened.current) return;
          opened.current = false;
          event.preventDefault();
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            opened.current = true;
            onOpen();
          }}
        >
          {writer ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />}
          {writer ? t('common.edit') : t('content.view')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Which languages a text has: a filled chip per language with a text, a dashed one without. */
export function LanguageChips({ texts }: { texts: LocalizedTexts }) {
  const { t } = useI18n();
  return (
    <span className="flex flex-wrap gap-1">
      {contentLocales.map((code) => {
        const name = localeNames[code];
        return texts[code] ? (
          <Badge key={code} variant="secondary">
            {name}
          </Badge>
        ) : (
          <Badge key={code} variant="outline" className="border-dashed font-normal text-muted-foreground" aria-label={t('content.language.missing', { language: name })}>
            <span aria-hidden="true" className="line-through decoration-muted-foreground/60">
              {name}
            </span>
          </Badge>
        );
      })}
    </span>
  );
}

/** A switch with its label and, below the label, a short line (why it is fixed) or its problem. */
export function SwitchRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onCheckedChange,
  error,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  error?: string | undefined;
}) {
  const { dir } = useI18n();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  // The switch leads its own label, so in a grid of rules each switch sits beside the words it belongs to; the row tints while on.
  return (
    <div
      data-slot="switch-row"
      className={cn('flex items-start gap-3 rounded-lg border px-3.5 py-3 transition-colors', checked && !disabled ? 'border-primary-line bg-primary-soft' : 'bg-card', error && 'border-destructive')}
    >
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        dir={dir}
        aria-invalid={Boolean(error)}
        aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
        className="mt-0.5 shrink-0"
      />
      <div className="grid min-w-0 gap-1">
        <Label htmlFor={id} className={cn('leading-snug', disabled && 'text-muted-foreground')}>
          {label}
        </Label>
        {hint && (
          <p id={hintId} className="text-xs leading-relaxed text-muted-foreground">
            {hint}
          </p>
        )}
        {error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** A section of a dialog's form: its title and its controls. */
export function FormSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cn('grid min-w-0 gap-4 border-t pt-5', className)}>
      <legend className="float-start col-span-full mb-0.5 w-full text-[0.8125rem] font-semibold text-secondary-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A count of characters against the most allowed. */
export function Counter({ value, max }: { value: string; max: number }) {
  const { t } = useI18n();
  const length = lengthOf(value);
  return (
    <span className={cn('justify-self-end text-xs tabular-nums', length > max ? 'text-destructive' : 'text-muted-foreground')} aria-hidden="true">
      {t('form.counter', { count: length, max })}
    </span>
  );
}

/**
 * A text in the three languages. A one-line text (a name, an option) has
 * one row per language, the language's name before a full-width input, so a
 * long name is read whole and the translations line up under each other; a
 * longer one (a prompt) is side by side from `sm`. Each input is in its
 * language's direction, with its counter. `label` names each input for a
 * screen reader (the language is the visible label).
 */
export function LocalizedInputs({
  id,
  value,
  max,
  onChange,
  readOnly,
  invalid,
  describedBy,
  multiline = false,
  compact = false,
  label,
}: {
  id: string;
  value: TextsForm;
  max: number;
  onChange: (value: TextsForm) => void;
  readOnly: boolean;
  invalid: boolean;
  describedBy?: string | undefined;
  multiline?: boolean;
  /** One line of inputs named by their placeholder (an option of a list), without labels and counters. */
  compact?: boolean;
  label?: (language: string) => string;
}) {
  if (!multiline) {
    return (
      <div className={cn('grid', compact ? 'gap-1.5' : 'gap-2')}>
        {contentLocales.map((code) => {
          const inputId = `${id}-${code}`;
          return (
            <div key={code} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1">
              {label ? (
                // The input is named by `label` (it says which entry it belongs to); the language shows beside it.
                <span aria-hidden="true" className="pt-2.5 text-xs text-muted-foreground">
                  {localeNames[code]}
                </span>
              ) : (
                <Label htmlFor={inputId} className="pt-2.5 text-xs font-normal text-muted-foreground">
                  {localeNames[code]}
                </Label>
              )}
              <Input
                id={inputId}
                lang={code}
                dir={dirOf(code)}
                value={value[code]}
                readOnly={readOnly}
                maxLength={max}
                autoComplete="off"
                aria-invalid={invalid && localeInvalid(value, code, max)}
                aria-describedby={describedBy}
                {...(label ? { 'aria-label': label(localeNames[code]) } : {})}
                onChange={(event) => onChange({ ...value, [code]: event.target.value })}
              />
              {!readOnly && !compact && (
                <span className="col-start-2 grid">
                  <Counter value={value[code]} max={max} />
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className={cn('grid sm:grid-cols-3', compact ? 'gap-2' : 'gap-3')}>
      {contentLocales.map((code) => {
        const inputId = `${id}-${code}`;
        const common = {
          id: inputId,
          lang: code,
          dir: dirOf(code),
          value: value[code],
          readOnly,
          maxLength: max,
          'aria-invalid': invalid && localeInvalid(value, code, max),
          'aria-describedby': describedBy,
          ...(label ? { 'aria-label': label(localeNames[code]) } : {}),
          ...(compact ? { placeholder: localeNames[code] } : {}),
          onChange: (event: { target: { value: string } }) => onChange({ ...value, [code]: event.target.value }),
        };
        if (compact) return multiline ? <Textarea key={code} {...common} rows={2} /> : <Input key={code} {...common} autoComplete="off" />;
        return (
          <div key={code} className="grid content-start gap-1.5">
            <Label htmlFor={inputId} className="text-xs font-normal text-muted-foreground">
              {localeNames[code]}
            </Label>
            {multiline ? <Textarea {...common} rows={2} /> : <Input {...common} autoComplete="off" />}
            {!readOnly && <Counter value={value[code]} max={max} />}
          </div>
        );
      })}
    </div>
  );
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Which input of a refused text is at fault: Persian and English when neither is written, else the long one or the one with a control character. */
function localeInvalid(value: TextsForm, code: keyof TextsForm, max: number): boolean {
  if (!value.fa.trim() && !value.en.trim()) return code !== 'tr';
  return lengthOf(value[code]) > max || CONTROL.test(value[code]);
}

export interface OrderItem {
  id: number;
  name: string;
  /** A code under the name (a field's key). */
  code?: string;
  muted?: boolean;
}

/**
 * A catalogue's order: every entry with up and down buttons (keyboard
 * reachable, named after the entry), saved at once as the whole list.
 */
export function CatalogOrderDialog<R>({
  items,
  onClose,
  save,
  onSaved,
  onStale,
}: {
  items: readonly OrderItem[];
  onClose: () => void;
  save: (ids: number[]) => Promise<R>;
  onSaved: (result: R) => void;
  onStale: () => void;
}) {
  const { t, locale } = useI18n();
  const [order, setOrder] = useState(() => items.map((item) => item.id));
  const [busy, setBusy] = useState(false);
  // An entry's arrow buttons by entry and direction (up: true), for the focus to move between them.
  const arrows = useRef(new Map<number, HTMLButtonElement>());
  const arrowKey = (id: number, up: boolean) => id * 2 + (up ? 0 : 1);
  // The arrow to focus once the moved order is drawn.
  const focusNext = useRef<number | null>(null);
  useEffect(() => {
    if (focusNext.current === null) return;
    arrows.current.get(focusNext.current)?.focus();
    focusNext.current = null;
  }, [order]);

  /** Moves the entry; when it reaches an end, its other arrow takes the focus (the pressed one is disabled there). */
  function move(index: number, by: -1 | 1) {
    const next = moved(order, index, by);
    const id = order[index]!;
    const target = index + by;
    if (target === 0 && by === -1) focusNext.current = arrowKey(id, false);
    else if (target === next.length - 1 && by === 1) focusNext.current = arrowKey(id, true);
    setOrder(next);
  }
  const arrowRef = (id: number, up: boolean) => (element: HTMLButtonElement | null) => {
    if (element) arrows.current.set(arrowKey(id, up), element);
    else arrows.current.delete(arrowKey(id, up));
  };
  const [problem, setProblem] = useWording();
  const byId = new Map(items.map((item) => [item.id, item]));
  const changed = order.join() !== items.map((item) => item.id).join();

  async function submit() {
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await save(order));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' && failure.reason === 'stale') onStale();
      else setProblem((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh]">
        <DialogHeader>
          <DialogTitle>{t('content.order.title')}</DialogTitle>
        </DialogHeader>
        <ol className="grid divide-y overflow-hidden rounded-xl border" aria-label={t('content.order.title')}>
          {order.map((id, index) => {
            const item = byId.get(id);
            const name = item?.name ?? String(id);
            return (
              <li key={id} className="flex items-center gap-3 bg-card px-3 py-2">
                <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-secondary-foreground tabular-nums">
                  {formatPlain(index + 1, locale)}
                </span>
                <span className="grid min-w-0 flex-1 justify-items-start">
                  <span className={cn('max-w-full truncate text-sm font-semibold', item?.muted && 'font-medium text-muted-foreground')}>
                    <bdi>{name}</bdi>
                  </span>
                  {item?.code && (
                    <code className="max-w-full truncate text-xs text-muted-foreground" dir="ltr">
                      {item.code}
                    </code>
                  )}
                </span>
                <Button
                  ref={arrowRef(id, true)}
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  disabled={index === 0 || busy}
                  onClick={() => move(index, -1)}
                  aria-label={t('content.order.up', { name })}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  ref={arrowRef(id, false)}
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  disabled={index === order.length - 1 || busy}
                  onClick={() => move(index, 1)}
                  aria-label={t('content.order.down', { name })}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ol>
        {problem && (
          <Alert variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              <Worded text={problem} />
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !changed}>
            {busy ? t('common.saving') : t('content.order.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What a page's list shows when nothing is there yet (or nothing matches), with the way to start for a writer. */
export function EmptyCatalogue({ text, action, icon }: { text: string; action?: ReactNode; icon?: LucideIcon }) {
  return <EmptyState icon={icon} title={text} action={action} />;
}
