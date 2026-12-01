import { SUPPORT_SETTINGS_BOUNDS, type AdminSupportReply, type AdminSupportSettings, type AdminSupportTag, type Locale, type SupportCategory } from '@app/shared';
import { ArrowLeft, ArrowRight, Info, MessageSquareText, Pencil, Plus, Tag, Tags } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { inDigitsOf, typedNumber, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { formatNumber, formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { saveSupportSettings, storeTag, supportCategories, supportKeys, updateSupportTag, useSupportReplies, useSupportSettings, useSupportTags } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { LanguageChips } from '../content/CatalogParts';
import { SettingsCard } from '../app/SettingsCard';
import { ReplyDialog } from './ReplyDialog';
import { TagDialog } from './TagDialog';

/**
 * `/support/settings`: the response times, the saved replies and the tags.
 * Everyone with `support.read` sees them; `support.manage` changes them.
 */
export function SupportSettingsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const manager = can(me, 'support.manage');
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        crumb={t('support.settings')}
        eyebrow={
          <Link to="/support" className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground">
            <Back className="size-4" aria-hidden="true" />
            {t('support.title')}
          </Link>
        }
        title={t('supportSettings.title')}
      />
      <TimesSection manager={manager} />
      <RepliesCard manager={manager} />
      <TagsCard manager={manager} />
    </div>
  );
}

// ─── Response times ─────────────────────────────────────────────────────────

interface TimesForm {
  defaultHours: string;
  categoryHours: Record<SupportCategory, string>;
  autoCloseDays: string;
  maxOpen: string;
}

function timesFormOf(settings: AdminSupportSettings, locale: Locale): TimesForm {
  const plain = (n: number) => formatPlain(n, locale);
  return {
    defaultHours: plain(settings.defaultHours),
    categoryHours: Object.fromEntries(supportCategories.map((code) => [code, settings.categoryHours[code] === undefined ? '' : plain(settings.categoryHours[code])])) as Record<SupportCategory, string>,
    autoCloseDays: plain(settings.autoCloseDays),
    maxOpen: plain(settings.maxOpen),
  };
}

function redigit(form: TimesForm, locale: Locale): TimesForm {
  return {
    defaultHours: inDigitsOf(form.defaultHours, locale),
    categoryHours: Object.fromEntries(Object.entries(form.categoryHours).map(([code, text]) => [code, inDigitsOf(text, locale)])) as Record<SupportCategory, string>,
    autoCloseDays: inDigitsOf(form.autoCloseDays, locale),
    maxOpen: inDigitsOf(form.maxOpen, locale),
  };
}

const sameForm = (a: TimesForm, b: TimesForm): boolean => JSON.stringify(redigit(a, 'en')) === JSON.stringify(redigit(b, 'en'));

type TimesProblems = Partial<Record<'defaultHours' | 'autoCloseDays' | 'maxOpen' | SupportCategory, { min: number; max: number }>>;

/** A field's bounds by the pointer a refusal names (`/defaultHours`, `/categoryHours/safety`, …); null for any other pointer. */
function boundsAt(pointer: string): [keyof TimesProblems, { min: number; max: number }] | null {
  const [top, sub] = pointer.split('/').slice(1);
  if (top === 'defaultHours') return ['defaultHours', SUPPORT_SETTINGS_BOUNDS.hours];
  if (top === 'autoCloseDays') return ['autoCloseDays', SUPPORT_SETTINGS_BOUNDS.autoCloseDays];
  if (top === 'maxOpen') return ['maxOpen', SUPPORT_SETTINGS_BOUNDS.maxOpen];
  const category = supportCategories.find((code) => code === sub);
  return top === 'categoryHours' && category ? [category, SUPPORT_SETTINGS_BOUNDS.hours] : null;
}

/** A refusal's field issues at their fields (each says its range), and whether any issue had no field here. */
function timesServerProblems(issues: readonly { pointer: string }[]): { problems: TimesProblems; unplaced: boolean } {
  const problems: TimesProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const at = boundsAt(issue.pointer);
    if (at) problems[at[0]] = at[1];
    else unplaced = true;
  }
  return { problems, unplaced };
}

/** The body of a save, or the fields out of range (a category left empty uses the default). */
function timesBody(form: TimesForm, baseVersion: string): { body: Record<string, unknown> } | { problems: TimesProblems } {
  const problems: TimesProblems = {};
  const read = (field: keyof TimesProblems, text: string, bounds: { min: number; max: number }) => {
    const n = typedNumber(text);
    if (n === null || n < bounds.min || n > bounds.max) {
      problems[field] = bounds;
      return null;
    }
    return n;
  };
  const defaultHours = read('defaultHours', form.defaultHours, SUPPORT_SETTINGS_BOUNDS.hours);
  const categoryHours: Partial<Record<SupportCategory, number>> = {};
  for (const code of supportCategories) {
    if (form.categoryHours[code].trim() === '') continue;
    const n = read(code, form.categoryHours[code], SUPPORT_SETTINGS_BOUNDS.hours);
    if (n !== null) categoryHours[code] = n;
  }
  const autoCloseDays = read('autoCloseDays', form.autoCloseDays, SUPPORT_SETTINGS_BOUNDS.autoCloseDays);
  const maxOpen = read('maxOpen', form.maxOpen, SUPPORT_SETTINGS_BOUNDS.maxOpen);
  if (Object.keys(problems).length > 0) return { problems };
  return { body: { baseVersion, defaultHours, categoryHours, autoCloseDays, maxOpen } };
}

function TimesSection({ manager }: { manager: boolean }) {
  const settings = useSupportSettings();
  if (settings.isPending) {
    return (
      <Card className="py-0">
        <TableSkeleton rows={3} />
      </Card>
    );
  }
  if (settings.isError) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  // A new version (a save here, a reload after a conflict) starts the form again from it.
  return <TimesCard key={settings.data.version} settings={settings.data} manager={manager} />;
}

/** The three main numbers of the card, in their order, with their labels. */
const mainFields: readonly (readonly ['defaultHours' | 'autoCloseDays' | 'maxOpen', MessageKey])[] = [
  ['defaultHours', 'supportSettings.defaultHours'],
  ['autoCloseDays', 'supportSettings.autoClose'],
  ['maxOpen', 'supportSettings.maxOpen'],
];

function TimesCard({ settings, manager }: { settings: AdminSupportSettings; manager: boolean }) {
  const { t, locale } = useI18n();
  const [initial, setInitial] = useState(() => timesFormOf(settings, locale));
  const [form, setForm] = useState(initial);
  const [problems, setProblems] = useState<TimesProblems>({});
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  useDigitsFollowLocale(locale, redigit, setInitial, setForm);
  const dirty = !sameForm(form, initial);
  const range = (field: keyof TimesProblems) => (problems[field] ? t('supportSettings.range', problems[field]) : undefined);

  async function save() {
    const checked = timesBody(form, settings.version);
    if ('problems' in checked) {
      setProblems(checked.problems);
      return;
    }
    setProblems({});
    setNotice(null);
    setSaving(true);
    try {
      const saved = await saveSupportSettings(checked.body);
      queryClient.setQueryData(supportKeys.settings, saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        // Changed meanwhile: the card starts again from what is stored now (its form is keyed by the version).
        showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: supportKeys.settings });
      } else if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        // A number the server holds out of its range (its bounds may be newer than this page's): said at that field.
        const placed = timesServerProblems(failure.errors);
        setProblems(placed.problems);
        if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  const number = (field: 'defaultHours' | 'autoCloseDays' | 'maxOpen', label: string) => (
    <Field id={`support-${field}`} label={label} error={range(field)}>
      {(control) => (
        <Input
          {...control}
          inputMode="numeric"
          autoComplete="off"
          className="w-28"
          value={form[field]}
          onChange={(event) => setForm((current) => ({ ...current, [field]: inDigitsOf(event.target.value, locale) }))}
        />
      )}
    </Field>
  );

  return (
    <SettingsCard
      title={t('supportSettings.times')}
      writable={manager}
      dirty={dirty}
      saving={saving}
      notice={notice}
      changed={{ updatedAt: settings.updatedAt, updatedBy: settings.updatedBy }}
      onSubmit={() => void save()}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setNotice(null);
      }}
    >
      <div className="grid gap-5 sm:grid-cols-3">
        {mainFields.map(([field, label]) => (
          <Fragment key={field}>{number(field, t(label))}</Fragment>
        ))}
      </div>
      {/* The hours per category in a quiet inset: each falls back to the default (its placeholder) when left empty. */}
      <fieldset className="grid gap-3 rounded-lg border bg-muted/50 px-4 pt-3 pb-4">
        <legend className="float-start mb-1 w-full text-sm font-semibold">{t('supportSettings.categoryHours')}</legend>
        {/* Labels share a two-line height, so the inputs stay on one line and a range error hangs below its own input. */}
        <div className="grid grid-cols-2 items-start gap-x-4 gap-y-3 sm:grid-cols-4 xl:grid-cols-7 [&_label]:min-h-10 [&_label]:items-end">
          {supportCategories.map((code) => (
            <Field key={code} id={`support-hours-${code}`} label={<span className="font-normal">{t(`supportCategory.${code}`)}</span>} error={range(code)}>
              {(control) => (
                <Input
                  {...control}
                  inputMode="numeric"
                  autoComplete="off"
                  className="w-28"
                  placeholder={form.defaultHours}
                  value={form.categoryHours[code]}
                  onChange={(event) => setForm((current) => ({ ...current, categoryHours: { ...current.categoryHours, [code]: inDigitsOf(event.target.value, locale) } }))}
                />
              )}
            </Field>
          ))}
        </div>
      </fieldset>
      <p className="flex items-start gap-2 text-[0.8125rem] text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {t('supportSettings.retention', { days: formatNumber(settings.retentionDays, locale) })}
      </p>
    </SettingsCard>
  );
}

// ─── Saved replies ──────────────────────────────────────────────────────────

function RepliesCard({ manager }: { manager: boolean }) {
  const { t, locale } = useI18n();
  const replies = useSupportReplies();
  const items = replies.data?.items ?? [];
  const [open, setOpen] = useState<AdminSupportReply | 'new' | null>(null);
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHead
        icon={MessageSquareText}
        title={t('supportReplies.title')}
        actions={
          manager && (
            <Button size="sm" variant="outline" onClick={() => setOpen('new')}>
              <Plus aria-hidden="true" />
              {t('supportReplies.add')}
            </Button>
          )
        }
      />
      {replies.isPending ? (
        <TableSkeleton rows={3} />
      ) : replies.isError ? (
        <div className="p-4">
          <LoadError error={replies.error} onRetry={() => void replies.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState compact icon={MessageSquareText} title={t('ticket.savedReplies.empty')} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t('supportReplies.col.title')}</TableHead>
              <TableHead className="hidden md:table-cell">{t('supportReplies.col.category')}</TableHead>
              <TableHead>{t('supportReplies.col.languages')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('supportReplies.col.order')}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">{t('common.actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((reply) => (
              <TableRow key={reply.id}>
                <TableCell className="max-w-0 min-w-36 whitespace-normal">
                  <button type="button" onClick={() => setOpen(reply)} className="block rounded-sm text-start font-semibold break-words hover:underline">
                    <bdi>{reply.title}</bdi>
                  </button>
                  <span className="mt-1 block text-xs text-muted-foreground md:hidden">{reply.category ? t(`supportCategory.${reply.category}`) : t('supportReplies.anyCategory')}</span>
                </TableCell>
                <TableCell className="hidden text-sm md:table-cell">
                  {reply.category ? (
                    <Badge variant="secondary" className="font-normal">
                      {t(`supportCategory.${reply.category}`)}
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">{t('supportReplies.anyCategory')}</span>
                  )}
                </TableCell>
                <TableCell>
                  <LanguageChips texts={reply.body} />
                </TableCell>
                <TableCell className="hidden text-sm text-secondary-foreground tabular-nums sm:table-cell">{formatPlain(reply.sort, locale)}</TableCell>
                <TableCell className="text-end">
                  {manager && (
                    <Button variant="ghost" size="icon" onClick={() => setOpen(reply)} aria-label={t('supportReplies.editFor', { title: reply.title })} title={t('common.edit')}>
                      <Pencil aria-hidden="true" />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {open && <ReplyDialog reply={open === 'new' ? null : open} manager={manager} onClose={() => setOpen(null)} />}
    </Card>
  );
}

// ─── Tags ───────────────────────────────────────────────────────────────────

function TagsCard({ manager }: { manager: boolean }) {
  const { t, dir } = useI18n();
  const tags = useSupportTags();
  const items = tags.data?.items ?? [];
  const [open, setOpen] = useState<AdminSupportTag | 'new' | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);

  async function setActive(tag: AdminSupportTag, active: boolean) {
    setSwitching(tag.id);
    try {
      storeTag((await updateSupportTag(tag.id, { active })).tag);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setSwitching(null);
    }
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHead
        icon={Tags}
        title={t('supportTags.title')}
        actions={
          manager && (
            <Button size="sm" variant="outline" onClick={() => setOpen('new')}>
              <Plus aria-hidden="true" />
              {t('supportTags.add')}
            </Button>
          )
        }
      />
      <div>
        {tags.isPending ? (
          <TableSkeleton rows={2} />
        ) : tags.isError ? (
          <div className="p-4">
            <LoadError error={tags.error} onRetry={() => void tags.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState compact icon={Tags} title={t('supportTags.empty')} />
        ) : (
          <ul className="grid sm:grid-cols-2">
            {items.map((tag) => (
              <li key={tag.id} className="flex min-h-14 min-w-0 items-center gap-3 border-b px-5 py-2.5 last:border-b-0 sm:odd:border-e sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
                <Tag className={cn('size-4 shrink-0', tag.active ? 'text-secondary-foreground' : 'text-muted-foreground')} strokeWidth={1.75} aria-hidden="true" />
                <span className={cn('min-w-0 flex-1 truncate text-sm font-medium', !tag.active && 'text-muted-foreground')} title={tag.name}>
                  <bdi>{tag.name}</bdi>
                </span>
                {manager ? (
                  <>
                    <Switch
                      checked={tag.active}
                      disabled={switching === tag.id}
                      onCheckedChange={(active) => void setActive(tag, active)}
                      aria-label={t('supportTags.activeFor', { name: tag.name })}
                      dir={dir}
                    />
                    <Button variant="ghost" size="icon" className="size-8" onClick={() => setOpen(tag)} aria-label={t('supportTags.renameFor', { name: tag.name })} title={t('supportTags.rename')}>
                      <Pencil aria-hidden="true" />
                    </Button>
                  </>
                ) : (
                  <Badge variant={tag.active ? 'success' : 'muted'} dot>
                    {tag.active ? t('supportTags.active') : t('supportTags.inactive')}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {open && <TagDialog tag={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </Card>
  );
}
