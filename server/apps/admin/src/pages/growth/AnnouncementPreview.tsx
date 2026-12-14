import type { AnnouncementKind, Locale } from '@app/shared';
import { Eye, Megaphone, X } from 'lucide-react';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { useI18n } from '@/i18n/useI18n';
import { brand } from '@/lib/brand';
import { cn } from '@/lib/utils';

type Theme = 'light' | 'dark';
const THEMES: readonly Theme[] = ['light', 'dark'];

/** The app's own surfaces in each theme; the brand's colour and the ink on it come from the brand. */
const SURFACES: Readonly<Record<Theme, { canvas: string; surface: string; line: string; text: string; muted: string; skeleton: string; scrim: string }>> = {
  light: { canvas: '#F4F4F6', surface: '#FFFFFF', line: '#E2E2E8', text: '#111114', muted: '#55555F', skeleton: '#E2E2E8', scrim: 'rgb(17 17 20 / 0.45)' },
  dark: { canvas: '#0A090E', surface: '#1E1B27', line: '#2E2A3A', text: '#F5F2FA', muted: '#B4AEC0', skeleton: '#26232F', scrim: 'rgb(0 0 0 / 0.6)' },
};

export interface AnnouncementLook {
  kind: AnnouncementKind;
  language: Locale;
  title: string;
  body: string;
  action: string;
  dismissible: boolean;
}

/**
 * An announcement as the app draws it, in one theme and one language: a
 * banner at the top of Discover, or a dialog over the screen. The colours
 * are the app's (fixed surfaces, the brand's colour), so it looks the same
 * in the panel's light and dark themes; an empty title or text shows its
 * label, greyed.
 */
export function AnnouncementFrame({ look, theme }: { look: AnnouncementLook; theme: Theme }) {
  const { t } = useI18n();
  const c = SURFACES[theme];
  const accent = brand.colors.brand[theme];
  const onAccent = brand.colors.onBrand[theme];
  const dir = look.language === 'fa' ? 'rtl' : 'ltr';
  const title = look.title.trim();
  const body = look.body.trim();
  const action = look.action.trim();
  // A dialog can always be closed: by its close, or by its only button.
  const closes = look.kind === 'banner' ? look.dismissible : look.dismissible || action === '';
  const texts = (
    <div className="grid min-w-0 flex-1 gap-1">
      <p data-slot="announcement-title" className={cn('text-sm leading-snug font-semibold break-words', title === '' && 'font-normal')} style={{ color: title === '' ? c.muted : c.text }}>
        {title === '' ? t('campaign.pushTitle') : title}
      </p>
      <p data-slot="announcement-body" className={cn('text-[0.8125rem] leading-relaxed break-words whitespace-pre-line', look.kind === 'banner' ? 'line-clamp-3' : 'line-clamp-8')} style={{ color: c.muted }}>
        {body === '' ? t('campaign.pushBody') : body}
      </p>
    </div>
  );
  const close = closes && (
    <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full" style={{ color: c.muted }}>
      <X className="size-4" />
    </span>
  );
  const button = action !== '' && (
    <span data-slot="announcement-action" className="inline-flex min-h-8 items-center justify-center rounded-full px-3.5 text-[0.8125rem] font-semibold" style={{ background: accent, color: onAccent }}>
      {action}
    </span>
  );
  const skeleton = (
    <div aria-hidden="true" className="grid gap-2.5 rounded-xl p-3" style={{ background: c.surface, boxShadow: `inset 0 0 0 1px ${c.line}` }}>
      <span className="h-24 rounded-lg" style={{ background: c.skeleton }} />
      <span className="h-2 w-1/2 rounded-full" style={{ background: c.skeleton }} />
      <span className="h-2 w-1/3 rounded-full" style={{ background: c.skeleton }} />
    </div>
  );
  return (
    <figure className="grid gap-1.5" data-slot="announcement-preview" data-theme={theme} data-kind={look.kind}>
      <div
        lang={look.language}
        dir={dir}
        className={cn('relative overflow-hidden rounded-2xl text-start ring-1 ring-black/10 dark:ring-white/15', look.kind === 'dialog' && 'min-h-72')}
        style={{ background: c.canvas }}
      >
        <div className="grid gap-3 p-3">
          <div aria-hidden="true" className="flex items-center gap-2 px-1 pt-1">
            <span className="h-2.5 w-20 rounded-full" style={{ background: c.text, opacity: 0.85 }} />
            <span className="ms-auto size-5 rounded-full" style={{ background: c.skeleton }} />
          </div>
          {look.kind === 'banner' && (
            <div className="grid gap-2.5 rounded-xl p-3" style={{ background: c.surface, boxShadow: `inset 0 0 0 1px ${c.line}` }}>
              <div className="flex items-start gap-2.5">
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full" style={{ background: accent, color: onAccent }}>
                  <Megaphone className="size-4" />
                </span>
                {texts}
                {close}
              </div>
              {button && <div className="flex justify-end">{button}</div>}
            </div>
          )}
          {skeleton}
        </div>
        {look.kind === 'dialog' && (
          <div className="absolute inset-0 grid place-items-center p-4" style={{ background: c.scrim }}>
            <div className="grid w-full gap-3 rounded-2xl p-4 shadow-lg" style={{ background: c.surface }}>
              <div className="flex items-start gap-2">
                {texts}
                {close}
              </div>
              {button && <div className="grid">{button}</div>}
            </div>
          </div>
        )}
      </div>
      <figcaption className="text-xs text-muted-foreground">{t(theme === 'light' ? 'theme.light' : 'theme.dark')}</figcaption>
    </figure>
  );
}

/** The announcement in the language being written, light and dark, beside the form. */
export function AnnouncementPreview({ look }: { look: AnnouncementLook }) {
  const { t } = useI18n();
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Eye} title={t('campaign.preview')} />
      <CardBody className="grid gap-4">
        {THEMES.map((theme) => (
          <AnnouncementFrame key={theme} look={look} theme={theme} />
        ))}
      </CardBody>
    </Card>
  );
}
