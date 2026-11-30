import { SUPPORT_SETTINGS_BOUNDS, type AdminSupportReply, type AdminSupportSettings, type AdminSupportTag, type Locale, type SupportCategory } from '@app/shared';
import { ArrowLeft, ArrowRight, Pencil, Plus, Settings } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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
        icon={Settings}
        eyebrow={
          <Link to="/support" className="inline-flex items-center gap-1 hover:text-foreground">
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
      <fieldset className="grid gap-3">
        <legend className="mb-3 text-sm font-medium">{t('supportSettings.categoryHours')}</legend>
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
      <p className="text-sm text-muted-foreground">{t('supportSettings.retention', { days: formatNumber(settings.retentionDays, locale) })}</p>
    </SettingsCard>
  );
}

// ─── Saved replies ──────────────────────────────────────────────────────────

/** A list card's title bar, with its action at the end. */
function CardBar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 sm:px-5">
      <h2 className="py-0.5 text-base font-semibold">{title}</h2>
      {children}
    </div>
  );
}

function RepliesCard({ manager }: { manager: boolean }) {
  const { t, locale } = useI18n();
  const replies = useSupportReplies();
  const items = replies.data?.items ?? [];
  const [open, setOpen] = useState<AdminSupportReply | 'new' | null>(null);
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardBar title={t('supportReplies.title')}>
        {manager && (
          <Button size="sm" variant="outline" onClick={() => setOpen('new')}>
            <Plus aria-hidden="true" />
            {t('supportReplies.add')}
          </Button>
        )}
      </CardBar>
      {replies.isPending ? (
        <TableSkeleton rows={3} />
      ) : replies.isError ? (
        <div className="p-4">
          <LoadError error={replies.error} onRetry={() => void replies.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t('ticket.savedReplies.empty')}</p>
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
                  <button type="button" onClick={() => setOpen(reply)} className="block rounded-md text-start font-medium break-words outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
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
                <TableCell className="hidden text-sm text-muted-foreground tabular-nums sm:table-cell">{formatPlain(reply.sort, locale)}</TableCell>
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
      <CardBar title={t('supportTags.title')}>
        {manager && (
          <Button size="sm" variant="outline" onClick={() => setOpen('new')}>
            <Plus aria-hidden="true" />
            {t('supportTags.add')}
          </Button>
        )}
      </CardBar>
      <div>
        {tags.isPending ? (
          <TableSkeleton rows={2} />
        ) : tags.isError ? (
          <div className="p-4">
            <LoadError error={tags.error} onRetry={() => void tags.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t('supportTags.empty')}</p>
        ) : (
          <ul className="grid sm:grid-cols-2">
            {items.map((tag) => (
              <li key={tag.id} className="flex min-w-0 items-center gap-3 border-b px-4 py-2.5 sm:odd:border-e">
                <span className={cn('min-w-0 flex-1 truncate text-sm font-medium', !tag.active && 'text-muted-foreground')} title={tag.name}>
                  <bdi>{tag.name}</bdi>
                </span>
                {manager ? (
                  <>
                    <Switch checked={tag.active} disabled={switching === tag.id} onCheckedChange={(active) => void setActive(tag, active)} aria-label={t('supportTags.activeFor', { name: tag.name })} dir={dir} />
                    <Button variant="ghost" size="icon" className="size-8" onClick={() => setOpen(tag)} aria-label={t('supportTags.renameFor', { name: tag.name })} title={t('supportTags.rename')}>
                      <Pencil aria-hidden="true" />
                    </Button>
                  </>
                ) : (
                  <StatusDot tone={tag.active ? 'green' : 'gray'}>{tag.active ? t('supportTags.active') : t('supportTags.inactive')}</StatusDot>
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
