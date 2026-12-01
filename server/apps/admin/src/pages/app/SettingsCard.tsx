import type { AdminRef } from '@app/shared';
import { Clock, Lock, Save, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHead } from '@/components/ui/card';
import type { Tone } from '@/components/ui/icon-chip';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * One card of a settings page: a subtle header (an optional icon chip, the
 * title, its pills), its own small form, and a footer with who changed it
 * last, the refusal of its last save (read aloud), Discard and Save. Save
 * stays a quiet outline until something changed; then it is the brand's
 * gradient, the one main action of the card being edited. A card the admin
 * may not change says so in its header and has no buttons.
 */
export function SettingsCard({
  title,
  titleId,
  icon,
  tone = 'neutral',
  badges,
  writable,
  dirty,
  saving,
  notice,
  changed,
  onSubmit,
  onDiscard,
  className,
  children,
}: {
  title: string;
  titleId?: string;
  icon?: LucideIcon | undefined;
  tone?: Tone;
  badges?: ReactNode;
  writable: boolean;
  dirty: boolean;
  saving: boolean;
  notice: Wording | null;
  changed: { updatedAt: string | null; updatedBy: AdminRef | null } | null;
  onSubmit: () => void;
  onDiscard: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { t, locale } = useI18n();
  const when = changed?.updatedAt ? formatDateTime(changed.updatedAt, locale) : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (writable && dirty && !saving) onSubmit();
  }

  return (
    <Card className={cn('gap-0 overflow-hidden py-0', className)}>
      <form onSubmit={submit} noValidate className="contents">
        <CardHead
          icon={icon}
          tone={tone}
          title={titleId ? <span id={titleId}>{title}</span> : title}
          hint={badges}
          actions={
            !writable && (
              <Badge variant="muted">
                <Lock aria-hidden="true" />
                {t('settings.readOnlyBadge')}
              </Badge>
            )
          }
        />
        <div data-slot="card-content" className="px-5 pt-5 pb-6">
          {/* A field label that wraps keeps readable line spacing (the shared label is set solid). */}
          <fieldset disabled={!writable || saving} className="grid min-w-0 gap-5 [&_[data-slot=label]]:leading-snug">
            {children}
          </fieldset>
        </div>
        <div data-slot="card-footer" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-muted/40 px-5 py-3">
          {/* Sized by its text: when the line and the buttons do not fit side by side, the buttons go under it instead of squeezing it word by word. */}
          <div className="min-w-0 flex-auto text-xs text-muted-foreground" aria-live="polite">
            {notice ? (
              <span className="flex items-start gap-2 text-sm text-destructive">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <Worded text={notice} />
              </span>
            ) : (
              when && (
                <span className="inline-flex items-start gap-1.5">
                  <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {changed?.updatedBy ? (
                      <Worded
                        text={(t) =>
                          t('settings.changedBy', {
                            time: when,
                            name: changed.updatedBy?.displayName ?? '',
                          })
                        }
                      />
                    ) : (
                      t('settings.changedAt', { time: when })
                    )}
                  </span>
                </span>
              )
            )}
          </div>
          {writable && (
            <div className="ms-auto flex gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={!dirty || saving} onClick={onDiscard}>
                {t('form.discard')}
              </Button>
              {/* Solid, never the gradient: a page holds several cards, and two edited at once must not show two gradient actions. */}
              <Button type="submit" size="sm" variant={dirty ? 'default' : 'outline'} disabled={!dirty || saving}>
                <Save aria-hidden="true" />
                {saving ? t('common.saving') : t('settings.save')}
              </Button>
            </div>
          )}
        </div>
      </form>
    </Card>
  );
}
