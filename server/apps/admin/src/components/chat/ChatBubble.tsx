import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * One message of a chat as the panel draws it (a report's evidence, a
 * person's conversations, a support request): a list item on its sender's
 * side, a header line (who, badges, kind, flags), an optional quote, the
 * body and its time. The body takes its own direction (`dir="auto"`); the
 * item never wraps past 85% of the column. Facts on one line (a time, a
 * note) are apart by spacing, not by a middle dot, which reads as a Persian
 * zero next to digits.
 *
 * Tones: `end` the accent's soft tint (the person whose page it is, or the
 * team), `start` the quiet grey, `dashed` a dashed outline (anyone else),
 * `note` a dashed amber card (a note only the team reads).
 */

const toneClass = {
  end: 'border-primary-line bg-primary-soft',
  start: 'border-border bg-muted',
  dashed: 'border-dashed border-border-strong bg-card',
  note: 'border-dashed border-warning-dot/60 bg-warning-soft',
} as const;

export function ChatBubble({
  side,
  tone,
  label,
  kind,
  flags = [],
  badges,
  ring = false,
  quote,
  at,
  timeOnly = false,
  note,
  avatar,
  labelHidden = false,
  children,
}: {
  side: 'start' | 'end';
  tone: keyof typeof toneClass;
  /** Who sent it: a role word or a name. */
  label: ReactNode;
  /** A messageKind name (or 'request'); none or 'text' shows no kind badge. */
  kind?: string | undefined;
  /** messageFlag names. */
  flags?: readonly string[] | undefined;
  /** Badges after the label, before the kind. */
  badges?: ReactNode | undefined;
  /** An outline that marks the message (a report's named message). */
  ring?: boolean | undefined;
  /** Shown above the body (the message a reply answers). */
  quote?: ReactNode | undefined;
  at: string;
  /** The time alone (the list shows the day elsewhere). */
  timeOnly?: boolean | undefined;
  /** After the time, e.g. "copied late". */
  note?: string | undefined;
  /** A face or an icon chip beside the bubble, on its sender's side (decorative). */
  avatar?: ReactNode | undefined;
  /** Whose it is can be seen from its side alone (a talk of two): only a screen reader is told. */
  labelHidden?: boolean | undefined;
  /** The body; nothing when null or undefined. */
  children?: ReactNode | undefined;
}) {
  const { t, locale } = useI18n();
  return (
    <li className={cn('flex items-start gap-2.5', side === 'end' ? 'justify-end' : 'justify-start')}>
      {avatar && side === 'start' && <span className="mt-0.5 shrink-0">{avatar}</span>}
      <div
        className={cn(
          'grid max-w-[85%] min-w-0 gap-1.5 rounded-xl border px-3.5 py-2.5 text-sm text-foreground',
          toneClass[tone],
          ring && 'ring-2 ring-warning-dot ring-offset-2 ring-offset-card',
        )}
      >
        <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground', labelHidden && 'sr-only')}>
          <span className="font-semibold text-foreground">{label}</span>
          {badges}
          {kind !== undefined && kind !== 'text' && <Badge variant="outline">{t(`messageKind.${kind}` as MessageKey)}</Badge>}
          {flags.map((flag) => (
            <Badge key={flag} variant={flag === 'risky' || flag === 'harsh' ? 'warning' : 'outline'}>
              {t(`messageFlag.${flag}` as MessageKey)}
            </Badge>
          ))}
        </span>
        {quote}
        {children !== null && children !== undefined && (
          <p dir="auto" className="leading-relaxed break-words whitespace-pre-wrap">
            {children}
          </p>
        )}
        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
          <time dateTime={at}>{timeOnly ? formatTime(at, locale) : formatDateTime(at, locale)}</time>
          {note && <span>{note}</span>}
        </span>
      </div>
      {avatar && side === 'end' && <span className="mt-0.5 shrink-0">{avatar}</span>}
    </li>
  );
}

/** A chat event without a bubble (a call, a reaction, an unsend): one quiet line in the middle of the column; `mirror` turns a direction-bearing icon in a right-to-left page. */
export function ChatLine({
  icon: Icon,
  at,
  timeOnly = false,
  note,
  mirror = false,
  children,
}: {
  icon: LucideIcon;
  at: string;
  timeOnly?: boolean | undefined;
  note?: string | undefined;
  mirror?: boolean;
  children: ReactNode;
}) {
  const { locale } = useI18n();
  return (
    <li className="flex justify-center">
      <span className="inline-flex max-w-[85%] min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-full border bg-card px-3 py-1 text-center text-xs text-muted-foreground">
        <Icon className={cn('size-3.5 shrink-0', mirror && 'rtl:-scale-x-100')} aria-hidden="true" />
        {children}
        <time dateTime={at} className="whitespace-nowrap tabular-nums">
          {timeOnly ? formatTime(at, locale) : formatDateTime(at, locale)}
        </time>
        {note && <span>{note}</span>}
      </span>
    </li>
  );
}
