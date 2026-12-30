import faceA from '@/assets/preview/small-a.webp';
import faceB from '@/assets/preview/small-b.webp';
import faceC from '@/assets/preview/small-f.webp';
import { cn } from '@/lib/utils';
import type { GlyphName } from '../glyphs';
import { auroraStyle, type LookName } from '../look';
import { Glyph, Shot, Words } from '../pieces';
import { app, digits, said, sample } from '../words';

/** The plans, as somebody sees them who was liked and wants to know by whom. */
export function MoneyScene({ look }: { look: LookName }) {
  const benefits: readonly GlyphName[] = ['heart', 'endless', 'star', 'rewind'];
  return (
    <div className="absolute inset-0 overflow-hidden text-white" style={auroraStyle(look)}>
      <span className="absolute start-3 top-10 grid size-10 place-items-center rounded-full bg-white/18 shadow-[inset_0_0_0_1px_rgb(255_255_255/.4)]">
        <Glyph name="close" size={21} />
      </span>
      <div className="absolute inset-x-0 top-13 flex justify-center">
        <Hidden src={faceA} turn={10} className="-me-5" />
        <Hidden src={faceB} front />
        <Hidden src={faceC} turn={-10} className="-ms-5" />
      </div>
      <div className="absolute inset-x-6 top-[198px] text-center">
        <Words role="h1" ink="inherit">{`${digits(12)} ${said.likes_count}`}</Words>
        <Words ink="inherit" className="text-white/90">
          {app.paywall_likes_line}
        </Words>
      </div>
      <div className="absolute inset-x-0 top-[276px] bottom-0 grid content-start gap-3.5 px-5 pt-4.5" style={{ borderStartStartRadius: 'var(--l-rsheet)', borderStartEndRadius: 'var(--l-rsheet)', background: 'var(--l-surfacesheet)' }}>
        <span className="flex h-12 rounded-full" style={{ background: 'linear-gradient(270deg, var(--l-tintrose), var(--l-tintsand))' }}>
          {sample.plans.map((plan, i) => (
            <span key={plan} className="m-0.75 flex flex-1 items-center justify-center gap-1.5 rounded-full" style={i === 1 ? { background: 'linear-gradient(100deg, #FFDF8E, #F3B13C)', color: '#4A2C00' } : { color: 'var(--l-tintrose-ink)' }}>
              <Glyph name={i === 1 ? 'crownSolid' : 'sparkle'} size={17} />
              <Words role="labelsm" ink="inherit" style={{ fontWeight: 700 }}>
                {plan}
              </Words>
            </span>
          ))}
        </span>
        <ul className="grid gap-2.5">
          {sample.benefits.map((benefit, i) => (
            <li key={benefit} className="flex items-center gap-3">
              <span className="grid size-8 place-items-center rounded-[11px]" style={{ background: 'var(--l-tintsand)', color: 'var(--l-tintsand-ink)' }}>
                <Glyph name={benefits[i] ?? 'check'} size={17} />
              </span>
              <Words>{benefit}</Words>
            </li>
          ))}
        </ul>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {sample.months.map((month, i) => {
            const picked = i === 1;
            const off = 'off' in month ? month.off : undefined;
            return (
              <span key={month.title} className="relative grid h-[132px] content-start justify-items-center pt-4" style={{ borderRadius: 'var(--l-rcard)', background: picked ? 'var(--l-primarytint)' : undefined, boxShadow: picked ? 'inset 0 0 0 2px var(--l-primary)' : 'inset 0 0 0 1px var(--l-linestrong)' }}>
                {picked && (
                  <span className="absolute -top-2.5 rounded-full px-2.5 text-[11px] leading-[20px] font-bold text-white" style={{ background: 'var(--l-moneyfill)' }}>
                    {app.paywall_pick}
                  </span>
                )}
                <Words role="labelsm">{month.title}</Words>
                <Words role="h3" style={{ font: '700 18px/30px var(--font-ui)' }}>
                  {month.each}
                </Words>
                <Words role="caption" ink="text2" style={{ font: '400 11px/17px var(--font-ui)' }}>
                  {said.paywall_unit_month}
                </Words>
                {off !== undefined && (
                  <span className="mt-1.5 rounded-full px-2 text-[11px] leading-[19px] font-bold" style={{ background: 'var(--l-tagfill)', color: '#fff' }}>
                    {said.paywall_save(off)}
                  </span>
                )}
              </span>
            );
          })}
        </div>
        <span className="mt-1 flex h-13 items-center justify-center gap-2 rounded-full text-white" style={{ background: 'var(--l-moneyfill)', boxShadow: '0 16px 28px -14px rgb(110 40 180 / .65)' }}>
          <Glyph name="crown" size={19} />
          <Words role="label" ink="inherit">
            {said.paywall_cta(sample.price)}
          </Words>
        </span>
        <Words role="caption" ink="text3" className="text-center" style={{ font: '400 12px/18px var(--font-ui)' }}>
          {sample.renew}
        </Words>
        <span className="flex justify-center gap-7">
          {[app.paywall_restore, app.paywall_terms, app.paywall_privacy].map((link) => (
            <Words key={link} role="caption" ink="text2">
              {link}
            </Words>
          ))}
        </span>
      </div>
    </div>
  );
}

function Hidden({ src, turn = 0, front = false, className }: { src: string; turn?: number; front?: boolean; className?: string }) {
  return (
    <span className={cn('relative mt-2 h-29 w-20.5 overflow-hidden rounded-[18px]', front && 'z-1 -mt-0.5 h-30', className)} style={{ rotate: `${turn}deg`, boxShadow: '0 0 0 2.5px rgb(255 255 255 / .85), 0 16px 26px -14px rgb(20 5 60 / .8)' }}>
      <Shot src={src} at="50% 18%" className="scale-125 blur-[9px]" />
      <span aria-hidden="true" className="absolute inset-0 bg-linear-to-b from-[#c49ad8]/35 to-[#5a2f9e]/60" />
      {front && (
        <span className="absolute top-1/2 left-1/2 grid size-10.5 -translate-1/2 place-items-center rounded-full bg-white/25 shadow-[inset_0_0_0_1px_rgb(255_255_255/.6)]">
          <Glyph name="lock" size={19} />
        </span>
      )}
    </span>
  );
}
