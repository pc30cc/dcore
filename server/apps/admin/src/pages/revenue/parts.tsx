import type { AdminUserRef, WalletItem } from '@app/shared';
import { ChevronDown, Copy, MessageCircle, Sparkles, Star, Zap, type LucideIcon } from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { UserRef } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { localized } from '@/lib/format';
import { moneyParts } from '@/lib/money';
import { purchaseStateTone, type PurchaseState } from '@/lib/purchases';
import { usePlans } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

/**
 * Small views the revenue pages, the plans and store products pages and the
 * person's purchases and wallet tabs share: a plan by its name, a person (or
 * no account), a state as a pill, a wallet item's chip, a block's header.
 */

/** A plan by its name in the panel's language with its key under it; the key alone without billing.read or for a plan the catalogue lacks. */
export function PlanName({ planKey, inline = false, end = false }: { planKey: string; inline?: boolean; end?: boolean }) {
  const { locale } = useI18n();
  const { me } = useSession();
  const plans = usePlans(can(me, 'billing.read'));
  const plan = plans.data?.items.find((item) => item.key === planKey);
  if (!plan) {
    return (
      <span dir="ltr" className="font-mono text-xs">
        {planKey}
      </span>
    );
  }
  const name = localized(plan.names, locale, plan.key);
  if (inline) return <bdi className="font-medium">{name}</bdi>;
  return (
    <span className={cn('grid gap-0.5', end ? 'justify-items-end' : 'justify-items-start')}>
      <span className="text-sm font-medium text-foreground">{name}</span>
      <span dir="ltr" className="font-mono text-xs text-muted-foreground">
        {plan.key}
      </span>
    </span>
  );
}

/**
 * A person (photo, name, public id, their page), a deleted account (no page
 * to open), or no account at all ("—" when `compact`: a list's state says it).
 */
export function PersonCell({
  user,
  wrap = false,
  state,
  compact = false,
  size,
}: {
  user: AdminUserRef | null;
  wrap?: boolean;
  state?: unknown;
  compact?: boolean;
  size?: 32 | 36 | 40;
}) {
  const { t } = useI18n();
  if (!user) return <span className="text-sm text-muted-foreground">{compact ? t('common.none') : t('purchases.unclaimed')}</span>;
  if (user.status === 'purged') {
    return (
      <span className="grid justify-items-start">
        <span className="text-sm text-muted-foreground">{t('chats.deletedAccount')}</span>
        <span dir="ltr" className="font-mono text-xs text-muted-foreground">
          {user.id}
        </span>
      </span>
    );
  }
  return <UserRef user={user} wrap={wrap} state={state} {...(size ? { size } : {})} />;
}

/** A state's tone (a row's dot) as the soft pill of that tone. */
const PILL = { green: 'success', amber: 'warning', red: 'destructive', gray: 'muted', blue: 'info' } as const;
export type StateTone = keyof typeof PILL;

/** A state as a soft pill with its dot (the lists' and pages' one look for a state). */
export function StatePill({ tone, children, className }: { tone: StateTone; children: ReactNode; className?: string | undefined }) {
  return (
    <Badge variant={PILL[tone]} dot className={className}>
      {children}
    </Badge>
  );
}

/** A purchase's state as its pill (green live access, amber waiting or at risk, grey over, red refunded). */
export function PurchaseStateDot({ state, className }: { state: PurchaseState; className?: string }) {
  const { t } = useI18n();
  return (
    <StatePill tone={purchaseStateTone[state]} className={className}>
      {t(`purchaseState.${state}`)}
    </StatePill>
  );
}

/**
 * An amount, the number before the word. One that went back is grey with a
 * line through its middle (the browser's own line sits on top of Persian
 * figures, and breaks where the size changes).
 */
export function Amount({ micros, currency, back = false, size = 'sm' }: { micros: string; currency: string; back?: boolean; size?: 'sm' | 'lg' }) {
  const { locale } = useI18n();
  const { figure, unit } = moneyParts(micros, currency, locale);
  const Tag = back ? 's' : 'span';
  return (
    <Tag className={cn('whitespace-nowrap no-underline', back && 'relative text-muted-foreground after:absolute after:inset-x-0 after:top-1/2 after:h-px after:bg-current')}>
      <span className={cn('font-bold', size === 'lg' ? 'text-[1.375rem] leading-9 sm:text-[1.75rem]' : 'text-[0.9375rem] leading-6', back && 'font-medium')}>{figure}</span>{' '}
      {unit && <span className={size === 'lg' ? 'text-[0.8125rem]' : 'text-xs text-muted-foreground'}>{unit}</span>}
    </Tag>
  );
}

const ITEM_ICON: Readonly<Record<WalletItem, LucideIcon>> = { superlike: Star, boost: Zap, spotlight: Sparkles, dm: MessageCircle };

/** A wallet item's chip: super likes pink (likes), the rest violet; decorative (the item's name is beside it). */
export function WalletItemChip({ item, size = 'md', className }: { item: WalletItem; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return <IconChip icon={ITEM_ICON[item]} tone={item === 'superlike' ? 'pink' : 'violet'} size={size} {...(className ? { className } : {})} />;
}

/**
 * The header of a card whose title needs a sentence under it (a form's
 * section, a table with a rule): the icon chip, the title (an h2) and the
 * sentence, the card's own controls at the end, over a hairline.
 */
export function BlockHead({
  icon,
  tone = 'neutral',
  title,
  description,
  actions,
  className,
}: {
  icon: LucideIcon;
  tone?: Tone;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div data-slot="card-head" className={cn('flex flex-wrap items-start gap-x-3 gap-y-3 border-b px-5 py-4', className)}>
      <IconChip icon={icon} tone={tone} />
      <div className="grid min-w-0 flex-1 basis-52 gap-0.5">
        <h2 data-slot="card-title" className="text-card-title font-semibold">
          {title}
        </h2>
        {description && <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A card whose body follows a `BlockHead` (or a `CardHead`): the surface without its own padding, a section. */
export function Block({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="card" className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card', className)} {...props} />;
}

/**
 * A card that shows only its name until it is wanted (the technical details,
 * the names in the other languages). `start` has it open at first; `open`
 * keeps it open, whatever is tapped: there is room for it, or something in
 * it was changed.
 */
export function Fold({
  icon,
  tone = 'neutral',
  title,
  about,
  start = false,
  open = false,
  children,
}: {
  icon: LucideIcon;
  tone?: Tone;
  title: string;
  about?: ReactNode;
  start?: boolean;
  open?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [wanted, setWanted] = useState(start);
  const shown = wanted || open;
  const head = 'flex min-h-18 w-full items-center gap-3.5 px-4 py-3 text-start sm:px-5';
  const words = (
    <>
      <IconChip icon={icon} tone={tone} size="lg" />
      <span className="grid min-w-0 flex-1">
        <span className="text-base leading-7 font-bold">{title}</span>
        {about && <span className="text-[0.8125rem] leading-[1.7] font-normal text-muted-foreground">{about}</span>}
      </span>
    </>
  );
  return (
    <section aria-label={title} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <h2>
        {open ? (
          <span className={head}>{words}</span>
        ) : (
          <button type="button" aria-expanded={shown} aria-controls={id} onClick={() => setWanted(!shown)} className={cn(head, 'transition-colors duration-160 ease-standard hover:bg-accent')}>
            {words}
            <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-160 ease-standard', shown && 'rotate-180')} aria-hidden="true" />
          </button>
        )}
      </h2>
      {shown && (
        <div id={id} className="border-t">
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * Something that has to be written elsewhere exactly as it is (an id or a
 * price in the store's console, an order's number): what it is, its value,
 * and a button that copies it. `copied` is what is copied when the value is
 * shown otherwise (a price's digits without their separators).
 */
export function CopyLine({ label, value, copied = value, code = false }: { label: string; value: string; copied?: string; code?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-12 items-center gap-3 rounded-xl bg-muted/70 ps-4 pe-1">
      <span className="shrink-0 text-[0.8125rem] text-secondary-foreground">{label}</span>
      <span dir={code ? 'ltr' : undefined} className={cn('ms-auto min-w-0 font-semibold break-all select-all', code ? 'font-mono text-[0.8125rem]' : 'text-[0.9375rem]')}>
        {value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-10"
        aria-label={t('common.copyNamed', { what: label })}
        title={t('common.copy')}
        onClick={() => void navigator.clipboard?.writeText(copied).then(() => showToast((t) => t('common.copied')))}
      >
        <Copy aria-hidden="true" />
      </Button>
    </div>
  );
}
