import type { AdminStatsLive } from '@app/shared';
import photo from '@/assets/today.webp';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Who is here now, over the app's own colours and one of its own
 * photographs: the largest figure of the panel, and under it the day so far.
 */
export function OnlineHero({ data, className }: { data: AdminStatsLive; className?: string }) {
  const { t, locale } = useI18n();
  const figures = [
    { label: t('today.active'), value: data.activeToday },
    { label: t('today.calls'), value: data.callsLive },
    { label: t('today.messages'), value: data.messagesToday },
  ];
  return (
    <section
      aria-label={t('today.online')}
      data-slot="hero-tile"
      className={cn('relative isolate flex min-h-64 min-w-0 flex-col justify-between gap-6 overflow-hidden rounded-3xl bg-brand-gradient p-5 text-on-gradient shadow-[0_18px_40px_-20px_var(--gradient-mid)] sm:min-h-[17rem] sm:p-6', className)}
    >
      {/* The photograph takes the brand's colour towards the words before it fades into it: its light sky never ends in a haze. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 end-0 -z-20 w-[60%] max-w-[26rem] select-none ltr:[mask-image:linear-gradient(to_left,#000_52%,transparent)] rtl:[mask-image:linear-gradient(to_right,#000_52%,transparent)]"
      >
        <img src={photo} alt="" draggable={false} className="size-full object-cover object-[50%_22%]" />
        <span className="absolute inset-0 ltr:bg-[linear-gradient(to_left,transparent_34%,var(--gradient-mid)_92%)] rtl:bg-[linear-gradient(to_right,transparent_34%,var(--gradient-mid)_92%)]" />
      </div>
      {/* A dark veil from the foot: white reads on every part of the photograph. */}
      <span aria-hidden="true" className="absolute inset-0 -z-10 bg-[linear-gradient(to_top,rgb(20_8_48/0.42),transparent_58%)]" />
      <div className="grid gap-0.5">
        <p className="flex items-center gap-2.5 text-[0.9375rem] font-semibold">
          <span aria-hidden="true" className="relative grid size-3 place-items-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-[#b8ff3c]/60 [animation-duration:2.4s] motion-reduce:hidden" />
            <span className="size-2.5 rounded-full bg-[#b8ff3c]" />
          </span>
          {t('today.online')}
        </p>
        <p className="text-[3.5rem] leading-[1.1] font-extrabold sm:text-[3.75rem]">{data.online === null ? '—' : formatNumber(data.online, locale)}</p>
      </div>
      <dl className="flex flex-wrap gap-2.5">
        {figures.map(({ label, value }) => (
          <div key={label} className="grid min-w-[5.5rem] gap-0.5 rounded-2xl bg-[rgb(24_8_54/0.52)] px-3.5 py-2.5 ring-1 ring-white/15 ring-inset backdrop-blur-md">
            <dt className="text-xs leading-5 font-medium whitespace-nowrap">{label}</dt>
            <dd className="text-lg leading-7 font-bold">{formatNumber(value, locale)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
