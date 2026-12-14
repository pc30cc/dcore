import type { AdminReferralSettings, AdminReferralStats, WalletItem } from '@app/shared';
import { Gift, Lock, Save, Trophy, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { UserRef } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { digitsTyped } from '@/lib/campaigns';
import { formatDate, formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import {
  redigitReferral,
  referralFormOf,
  referralItems,
  referralKeys,
  referralRangeOf,
  referralRanges,
  referralRefusals,
  referralRefusalWord,
  referralSaved,
  referralServerProblems,
  referralValues,
  refusedTotal,
  saveReferralSettings,
  useReferralSettings,
  useReferralStats,
  type ReferralField,
  type ReferralForm,
  type ReferralNumberField,
  type ReferralProblems,
  type ReferralRange,
} from '@/lib/referrals';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const RANGE_WORD: Readonly<Record<ReferralRange, MessageKey>> = { '7': 'referrals.range.7', '30': 'referrals.range.30', '90': 'referrals.range.90' };

/** Each reward's fieldset: its legend and its two fields. */
const REWARD_SIDES: readonly { legend: MessageKey; item: 'inviterItem' | 'inviteeItem'; quantity: ReferralNumberField }[] = [
  { legend: 'referrals.reward.inviter', item: 'inviterItem', quantity: 'inviterQuantity' },
  { legend: 'referrals.reward.invitee', item: 'inviteeItem', quantity: 'inviteeQuantity' },
];

/** The limits under the rewards, in the form's order. */
const LIMIT_FIELDS: readonly { field: ReferralNumberField; label: MessageKey; hint: MessageKey }[] = [
  { field: 'capPer30Days', label: 'referrals.cap', hint: 'referrals.cap.hint' },
  { field: 'claimDays', label: 'referrals.claimDays', hint: 'referrals.claimDays.hint' },
  { field: 'pendingDays', label: 'referrals.pendingDays', hint: 'referrals.pendingDays.hint' },
];

/**
 * `/growth/referrals`: invites. The settings (on or off, when an invited
 * account qualifies, both rewards, the inviter's 30-day cap, the days a code
 * can be claimed and a claim waits), saved by `campaigns.write`; the counts
 * of each of the last days (UTC) and the people whose codes were claimed
 * most. A person's code is on their own page only.
 */
export function ReferralsPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'campaigns.write');
  const settings = useReferralSettings();
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('referrals.title')}
        description={t('referrals.description')}
        actions={
          !writer && (
            <Badge variant="muted">
              <Lock aria-hidden="true" />
              {t('settings.readOnlyBadge')}
            </Badge>
          )
        }
      />
      {settings.isError ? (
        <LoadError error={settings.error} onRetry={() => void settings.refetch()} />
      ) : settings.isPending ? (
        <Card className="gap-0 py-0" aria-busy="true">
          <TableSkeleton rows={6} />
        </Card>
      ) : (
        <SettingsCard key={settings.data.version} settings={settings.data} writer={writer} />
      )}
      <StatsCards />
    </div>
  );
}

function SettingsCard({ settings, writer }: { settings: AdminReferralSettings; writer: boolean }) {
  const { t, locale } = useI18n();
  const [initial, setInitial] = useState(() => referralFormOf(settings, locale));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, redigitReferral, setInitial, setForm);
  const [problems, setProblems] = useState<ReferralProblems>({});
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState(0);
  const formRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (refused === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [refused]);
  const dirty = !referralSaved(form, settings);
  const set = (patch: Partial<ReferralForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const err = (field: ReferralField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);

  async function save() {
    const checked = referralValues(form, settings.verificationAvailable);
    if (!('values' in checked)) {
      setProblems(checked.problems);
      setRefused((n) => n + 1);
      return;
    }
    setProblems({});
    setSaving(true);
    try {
      const saved = await saveReferralSettings({ baseVersion: settings.version, ...checked.values });
      queryClient.setQueryData(referralKeys.settings, saved);
      showToast((t) => t('referrals.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('referrals.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: referralKeys.settings });
      } else if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const placed = referralServerProblems(failure.errors);
        setProblems(placed.problems);
        setRefused((n) => n + 1);
        if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  const number = (field: ReferralNumberField, label: string, hint?: string) => (
    <Field key={field} id={`referral-${field}`} label={label} hint={hint} error={err(field)}>
      {(control) => <Input {...control} {...numberInput} className="w-24" value={form[field]} onChange={(event) => set({ [field]: digitsTyped(event.target.value, locale) })} />}
    </Field>
  );
  const reward = ({ legend, item: itemField, quantity: quantityField }: (typeof REWARD_SIDES)[number]) => (
    <fieldset key={itemField} className="grid content-start gap-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">{t(legend)}</legend>
      <Field id={`referral-${itemField}`} label={t('referrals.reward.item')}>
        {(control) => (
          <NativeSelect {...control} value={form[itemField]} onChange={(event) => set({ [itemField]: event.target.value as WalletItem })}>
            {referralItems.map((item) => (
              <option key={item} value={item}>
                {t(`walletItem.${item}`)}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {number(quantityField, t('referrals.reward.quantity'))}
    </fieldset>
  );

  return (
    <Card className="gap-0 py-0">
      <CardHead
        icon={Gift}
        tone="pink"
        title={t('referrals.settings')}
        actions={
          <Switch
            checked={form.enabled}
            disabled={!writer || saving}
            onCheckedChange={(enabled) => set({ enabled })}
            aria-label={t('referrals.enabled')}
          />
        }
      />
      <CardBody className="grid gap-5">
        <p className="text-sm text-muted-foreground">{t(form.enabled ? 'referrals.enabled.on' : 'referrals.enabled.off')}</p>
        <fieldset ref={formRef} disabled={!writer || saving} className="grid min-w-0 gap-5">
          <Field
            id="referral-qualify"
            label={t('referrals.qualify')}
            hint={settings.verificationAvailable ? undefined : t('referrals.qualify.unavailable')}
            error={err('qualify')}
          >
            {(control) => (
              <NativeSelect {...control} className="sm:max-w-md" value={form.qualify} onChange={(event) => set({ qualify: event.target.value as ReferralForm['qualify'] })}>
                <option value="approved">{t('referrals.qualify.approved')}</option>
                <option value="verified" disabled={!settings.verificationAvailable && form.qualify !== 'verified'}>
                  {t('referrals.qualify.verified')}
                </option>
              </NativeSelect>
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">{REWARD_SIDES.map((side) => reward(side))}</div>
          <div className="grid gap-5 sm:grid-cols-3 [&_label]:leading-snug">
            {LIMIT_FIELDS.map(({ field, label, hint }) => number(field, t(label), t(hint)))}
          </div>
        </fieldset>
        {writer && (
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <div className="min-w-0 flex-1 text-sm" aria-live="polite">
              {notice ? (
                <span className="flex items-center gap-2 text-destructive">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <Worded text={notice} />
                </span>
              ) : (
                <span className="text-muted-foreground">{dirty ? t('form.unsaved') : t('form.noChanges')}</span>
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
            <Button type="button" variant={dirty ? 'default' : 'outline'} gradient={dirty} disabled={!dirty || saving} onClick={() => void save()}>
              <Save aria-hidden="true" />
              {saving ? t('common.saving') : t('form.save')}
            </Button>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

/** The counts of the last days and the top inviters of the same days. */
function StatsCards() {
  const { t } = useI18n();
  const [range, setRange] = useState<ReferralRange>('30');
  const { from, to } = referralRangeOf(Number(range));
  const stats = useReferralStats(from, to);
  const picker = <Segmented label={t('referrals.range')} value={range} options={referralRanges} text={(option) => t(RANGE_WORD[option])} onChange={setRange} />;
  return (
    <>
      <Card className="gap-0 overflow-hidden py-0">
        <CardHead icon={Users} tone="blue" title={t('referrals.counts')} hint={t('referrals.counts.hint')} actions={picker} />
        {stats.isError ? (
          <div className="p-4">
            <LoadError error={stats.error} onRetry={() => void stats.refetch()} />
          </div>
        ) : stats.isPending ? (
          <TableSkeleton rows={6} />
        ) : (
          <CountsTable stats={stats.data} />
        )}
      </Card>
      <Card className="gap-0 overflow-hidden py-0">
        <CardHead icon={Trophy} tone="amber" title={t('referrals.top')} hint={t('referrals.top.hint')} />
        {stats.isError ? null : stats.isPending ? <TableSkeleton rows={4} /> : <TopTable stats={stats.data} />}
      </Card>
    </>
  );
}

function CountsTable({ stats }: { stats: AdminReferralStats }) {
  const { t, locale } = useI18n();
  const n = (value: number) => formatNumber(value, locale);
  const days = [...stats.days].reverse();
  const cells = (row: AdminReferralStats['totals']) => (
    <>
      <TableCell className="text-end">{n(row.claimed)}</TableCell>
      <TableCell className="text-end">{n(row.rewarded)}</TableCell>
      {referralRefusals.map((reason) => (
        <TableCell key={reason} className="text-end">
          {n(row.refused[reason])}
        </TableCell>
      ))}
      <TableCell className="text-end">{n(row.expired)}</TableCell>
    </>
  );
  return (
    <Table containerClassName={cn('max-h-[28rem] overflow-auto')}>
      <TableHeader className="sticky top-0 z-10">
        <TableRow>
          <TableHead>{t('referrals.col.day')}</TableHead>
          <TableHead className="text-end">{t('referrals.col.claimed')}</TableHead>
          <TableHead className="text-end">{t('referrals.col.rewarded')}</TableHead>
          {referralRefusals.map((reason) => (
            <TableHead key={reason} className="text-end">
              {t(referralRefusalWord[reason])}
            </TableHead>
          ))}
          <TableHead className="text-end">{t('referrals.col.expired')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow className="bg-muted/40 font-semibold">
          <TableCell>{t('referrals.total', { refused: n(refusedTotal(stats.totals.refused)) })}</TableCell>
          {cells(stats.totals)}
        </TableRow>
        {days.map((day) => (
          <TableRow key={day.day}>
            <TableCell className="whitespace-nowrap">{formatDate(`${day.day}T12:00:00.000Z`, locale)}</TableCell>
            {cells(day)}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function TopTable({ stats }: { stats: AdminReferralStats }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  // A person's page opens for a reader of people only.
  const linked = can(me, 'users.read');
  if (stats.topInviters.length === 0) return <EmptyState compact icon={Trophy} title={t('referrals.top.empty')} className="py-8" />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('referrals.col.person')}</TableHead>
          <TableHead className="text-end">{t('referrals.col.invited')}</TableHead>
          <TableHead className="text-end">{t('referrals.col.rewarded')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {stats.topInviters.map((row) => (
          <TableRow key={row.user.id}>
            <TableCell className="max-w-xs">
              <UserRef user={row.user} link={linked} />
            </TableCell>
            <TableCell className="text-end">{formatNumber(row.invited, locale)}</TableCell>
            <TableCell className="text-end">{formatNumber(row.rewarded, locale)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
