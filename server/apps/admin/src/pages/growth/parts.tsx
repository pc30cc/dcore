import type { AdminCampaign, CampaignStatus } from '@app/shared';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/select';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import type { AnnouncementPhase } from '@/lib/announcements';
import { wallTimeText } from '@/lib/campaigns';
import { cn } from '@/lib/utils';

/** A campaign's state as a pill with its dot: a draft grey, waiting blue, sending amber, sent green, failed red. */
const STATUS_VARIANT: Readonly<Record<CampaignStatus, 'muted' | 'info' | 'warning' | 'success' | 'outline' | 'destructive'>> = {
  draft: 'muted',
  scheduled: 'info',
  sending: 'warning',
  done: 'success',
  cancelled: 'outline',
  failed: 'destructive',
};

/** `hold`: a brake stopped it, which its state alone does not say. */
export function CampaignStatusBadge({ status, hold, className }: { status: AdminCampaign['status']; hold?: AdminCampaign['hold']; className?: string }) {
  const { t } = useI18n();
  const paused = hold === 'paused';
  return (
    <Badge variant={paused ? 'warning' : STATUS_VARIANT[status]} dot className={className}>
      {t(paused ? 'campaignStatus.paused' : `campaignStatus.${status}`)}
    </Badge>
  );
}

/** Where an announcement stands as a pill: a draft grey, waiting blue, showing green, past its end or ended plain. */
const PHASE: Readonly<Record<AnnouncementPhase, { variant: 'muted' | 'info' | 'success' | 'outline'; word: MessageKey }>> = {
  draft: { variant: 'muted', word: 'announcementPhase.draft' },
  scheduled: { variant: 'info', word: 'announcementPhase.scheduled' },
  live: { variant: 'success', word: 'announcementPhase.live' },
  over: { variant: 'outline', word: 'announcementPhase.over' },
  ended: { variant: 'outline', word: 'announcementPhase.ended' },
};

export function AnnouncementPhaseBadge({ phase, className }: { phase: AnnouncementPhase; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={PHASE[phase].variant} dot className={className}>
      {t(PHASE[phase].word)}
    </Badge>
  );
}

/** The way back from a page deeper than its section (the arrow follows the page's direction). */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  const { dir } = useI18n();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={to} className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground">
      <Arrow className="size-4" aria-hidden="true" />
      {children}
    </Link>
  );
}

/** A section title inside a card's body: 13 px semibold in the secondary ink, a hairline under it. */
export function SubTitle({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <h3 id={id} className={cn('border-b pb-2 text-[0.8125rem] font-semibold text-secondary-foreground', className)}>
      {children}
    </h3>
  );
}

/** A choice of several (genders, plans, stores) as checkable pills: the chosen ones in the brand's soft tint. */
export function CheckPills<V extends string>({
  label,
  options,
  value,
  text,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly V[];
  value: readonly V[];
  text: (option: V) => string;
  onChange: (value: V[]) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => {
        const on = value.includes(option);
        return (
          <label
            key={option}
            className={cn(
              'inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm transition-colors has-[:disabled]:cursor-default has-[:disabled]:opacity-70',
              on ? 'border-primary-line bg-primary-soft font-medium text-primary' : 'border-border-strong text-secondary-foreground hover:bg-muted',
            )}
          >
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={on}
              disabled={disabled}
              onChange={(event) => onChange(event.target.checked ? [...value, option] : value.filter((v) => v !== option))}
            />
            {text(option)}
          </label>
        );
      })}
    </div>
  );
}

const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

/**
 * A wall time (`HH:MM`) chosen from the day's quarters, written in the
 * panel's digits (the browser's own time field follows the browser's
 * language and clock); a stored time off the quarters stays offered.
 */
export function TimeSelect({
  id,
  value,
  onChange,
  className,
  ...aria
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string | undefined;
}) {
  const { t, locale } = useI18n();
  const options = value && !QUARTERS.includes(value) ? [...QUARTERS, value].sort() : QUARTERS;
  return (
    <div className={cn('w-32', className)}>
      <NativeSelect {...aria} id={id} value={value} onChange={(event) => onChange(event.target.value)} className="tabular-nums">
        {value === '' && <option value="">{t('common.none')}</option>}
        {options.map((time) => (
          <option key={time} value={time}>
            {wallTimeText(time, locale)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
