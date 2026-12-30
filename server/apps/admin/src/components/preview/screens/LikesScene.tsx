import type { ControlValues } from '@app/shared';
import clear from '@/assets/preview/small-c.webp';
import hiddenA from '@/assets/preview/small-a.webp';
import hiddenB from '@/assets/preview/small-b.webp';
import hiddenC from '@/assets/preview/small-e.webp';
import hiddenD from '@/assets/preview/small-f.webp';
import type { LookName } from '../look';
import { Disc, Glyph, Shot, Verified, Words } from '../pieces';
import { TabBar } from '../TabBar';
import { app, digits, said, sample } from '../words';

/** Likes: who is free to see today, and the soft figures the plan opens. */
export function LikesScene({ values, look }: { values: ControlValues; look: LookName }) {
  return (
    <>
      <div className="absolute inset-0 overflow-hidden px-5 pt-13" style={{ background: 'var(--l-bg)' }}>
        <div className="flex h-14 items-center justify-between">
          <span className="flex items-baseline gap-2">
            <span className="bg-clip-text text-[36px] leading-none font-extrabold text-transparent" style={{ backgroundImage: 'var(--l-badgefill)' }}>
              {digits(12)}
            </span>
            <Words role="h2">{said.likes_count}</Words>
          </span>
          <Disc glyph="bolt" size={42} icon={20} style={{ background: 'var(--l-surface2)', color: 'var(--l-text)' }} />
        </div>
        <div className="mt-1 flex gap-2.5">
          <span className="flex h-10.5 items-center gap-1.5 rounded-full px-3.5" style={{ background: 'var(--l-primarytint)', boxShadow: 'inset 0 0 0 1.6px var(--l-primary)', color: 'var(--l-text)' }}>
            <Glyph name="check" size={17} />
            <Words role="labelsm">{app.likes_filter_all}</Words>
          </span>
          <Chip text={`${app.likes_views} ${digits(4)}`} />
          <Chip text={`${app.likes_filter_super} ${digits(2)}`} />
        </div>
        <Words role="bodysm" ink="text2" className="mt-3">
          {app.likes_line}
        </Words>
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          <div className="relative h-57 overflow-hidden rounded-[22px]">
            <Shot src={clear} at="50% 26%" />
            <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/5" style={{ background: 'var(--l-photoscrimbottom)' }} />
            <span className="absolute start-2.5 top-2.5 rounded-full px-2.5 text-[12px] leading-[23px] font-bold text-white" style={{ background: 'var(--l-tagfill)' }}>
              {app.likes_free_today}
            </span>
            <span className="absolute inset-x-3 bottom-2.5 flex items-center gap-1.5">
              <Words role="bodystrong" ink="onphoto" style={{ fontWeight: 700 }}>
                {sample.shelfPeople[0]}
              </Words>
              <Verified look={look} size={16} />
              <span className="ms-auto grid size-9.5 place-items-center rounded-full text-white" style={{ background: 'var(--l-likefill)' }}>
                <Glyph name="heart" size={19} />
              </span>
            </span>
          </div>
          <Hidden src={hiddenA} gold />
          <Hidden src={hiddenB} />
          <Hidden src={hiddenC} />
          <Hidden src={hiddenD} />
          <Hidden src={hiddenA} gold />
        </div>
      </div>
      <span className="absolute inset-x-5 bottom-[92px] flex h-12.5 items-center justify-center gap-2 rounded-full text-white" style={{ background: 'var(--l-moneyfill)', boxShadow: '0 14px 26px -12px rgb(110 40 180 / .6)' }}>
        <Glyph name="crown" size={19} />
        <Words role="label" ink="inherit">
          {app.likes_see_all}
        </Words>
      </span>
      <TabBar values={values} look={look} at="likes" />
    </>
  );
}

function Chip({ text }: { text: string }) {
  return (
    <span className="flex h-10.5 items-center rounded-full px-3.5" style={{ boxShadow: 'inset 0 0 0 1px var(--l-linestrong)' }}>
      <Words role="labelsm">{text}</Words>
    </span>
  );
}

/** Somebody the plan would show: only a soft figure in the app's evening light. */
function Hidden({ src, gold = false }: { src: string; gold?: boolean }) {
  return (
    <div className="relative h-57 overflow-hidden rounded-[22px]" style={{ background: 'linear-gradient(180deg, #b9a6d8, #d79aae 52%, #5a3f9e)' }}>
      <Shot src={src} at="50% 20%" className="scale-125 opacity-70 mix-blend-luminosity blur-[16px]" />
      <span aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgb(150 120 215 / .5), rgb(214 130 160 / .42) 55%, rgb(74 48 148 / .74))' }} />
      <span className="absolute top-1/2 left-1/2 grid size-10.5 -translate-1/2 place-items-center rounded-full text-white" style={{ background: 'rgb(255 255 255 / .2)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .5)' }}>
        <Glyph name="lock" size={19} />
      </span>
      {gold && (
        <span className="absolute start-2.5 top-2.5 flex items-center gap-1 rounded-full px-2.5 text-[12px] leading-[23px] font-bold text-[#4A2C00]" style={{ background: 'linear-gradient(100deg, #FFE29A, #F2AE34)' }}>
          <Glyph name="star" size={13} />
          {app.likes_superlike}
        </span>
      )}
    </div>
  );
}
