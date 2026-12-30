import type { AdminUserRef } from '@app/shared';
import { User } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

type AvatarSize = 32 | 36 | 40 | 44 | 56 | 64 | 88;
const BOX: Readonly<Record<AvatarSize, string>> = { 32: 'size-8', 36: 'size-9', 40: 'size-10', 44: 'size-11', 56: 'size-14', 64: 'size-16', 88: 'size-22' };
const GLYPH: Readonly<Record<AvatarSize, string>> = { 32: 'size-[18px]', 36: 'size-5', 40: 'size-5', 44: 'size-5.5', 56: 'size-7', 64: 'size-8', 88: 'size-10' };

/** A person's photo (or a neutral icon), round. */
export function Avatar({ url, size = 32, className }: { url?: string | undefined; size?: AvatarSize; className?: string }) {
  const box = BOX[size];
  if (url) return <img src={url} alt="" className={cn(box, 'shrink-0 rounded-full bg-accent object-cover ring-1 ring-border', className)} />;
  return (
    <span className={cn(box, 'grid shrink-0 place-items-center rounded-full bg-accent text-muted-foreground', className)} aria-hidden="true">
      <User className={GLYPH[size]} strokeWidth={1.75} />
    </span>
  );
}

/**
 * A person as every admin list shows them: photo and name, a link to their
 * page. In a list the name is cut to one line (the whole name on hover);
 * `wrap` lets a detail card show it all. `size` is the photo's, `under` a
 * quiet line below the name. Their id is not written here: it is on their
 * page, to copy.
 */
export function UserRef({
  user,
  link = true,
  wrap = false,
  size = 32,
  className,
  state,
  under,
}: {
  user: AdminUserRef;
  link?: boolean;
  wrap?: boolean;
  size?: 32 | 36 | 40;
  className?: string;
  /** The navigation's state (the list view the person's page goes back to). */
  state?: unknown;
  under?: ReactNode;
}) {
  const { t } = useI18n();
  const name = user.name ?? t('users.noName');
  const body = (
    <span className={cn('flex min-w-0 items-center gap-3', className)}>
      <Avatar url={user.photoUrl} size={size} />
      <span className="grid min-w-0 justify-items-start gap-0.5">
        <span dir="auto" className={cn('max-w-full leading-snug font-semibold text-foreground', !user.name && 'font-medium text-muted-foreground', wrap ? 'break-words' : 'truncate')} title={wrap ? undefined : name}>
          {name}
        </span>
        {under && <span className="max-w-full truncate text-[0.8125rem] leading-snug text-muted-foreground">{under}</span>}
      </span>
    </span>
  );
  if (!link) return body;
  return (
    <Link to={`/users/${user.id}`} state={state} className="block min-w-0 rounded-md hover:[&_[dir=auto]]:underline">
      {body}
    </Link>
  );
}
