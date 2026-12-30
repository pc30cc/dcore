import type { ControlValues } from '@app/shared';
import person from '@/assets/preview/person.webp';
import type { LookName } from '../look';
import { Glyph, Shot, Verified, Words } from '../pieces';
import { TabBar } from '../TabBar';
import { app, digits, said, sample } from '../words';

const GLASS = { background: 'rgb(16 14 22 / .34)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .28)', backdropFilter: 'blur(12px) saturate(1.2)', WebkitBackdropFilter: 'blur(12px) saturate(1.2)' } as const;

/** Discover: one person over the whole screen, the ways to look around above and the three answers under the name. */
export function DiscoverScene({ values, look }: { values: ControlValues; look: LookName }) {
  return (
    <>
      <Shot src={person} at="50% 20%" className="absolute inset-0" />
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-40" style={{ background: 'var(--l-photoscrimtop)' }} />
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[56%]" style={{ background: 'var(--l-photoscrimbottom)' }} />
      <span aria-hidden="true" className="absolute inset-x-3 top-9.5 flex gap-1">
        {[true, false, false, false].map((on, i) => (
          <span key={i} className="h-1 flex-1 rounded-full" style={{ background: on ? '#fff' : 'rgb(255 255 255 / .4)' }} />
        ))}
      </span>
      <div className="absolute inset-x-3.5 top-13 flex items-center justify-between text-white">
        <span className="grid h-9.5 w-11.5 place-items-center rounded-full" style={GLASS}>
          <Glyph name="bolt" size={20} />
        </span>
        <span className="flex h-9.5 items-center rounded-full p-1" style={GLASS}>
          <span className="grid h-full place-items-center rounded-full bg-white px-3 text-[13px] font-bold text-[#17131F]">{app.discover_for_you}</span>
          <span className="px-3 text-[13px] font-bold">{app.tab_explore}</span>
        </span>
        <span className="flex h-9.5 items-center gap-4.5 rounded-full px-3.5" style={GLASS}>
          <Glyph name="people" size={20} />
          <Glyph name="tune" size={20} />
        </span>
      </div>
      <div className="absolute inset-x-5 bottom-[106px] text-white">
        <span className="flex items-center gap-2">
          <span className="text-[30px] leading-[44px] font-bold" style={{ textShadow: 'var(--l-phototextshadow)' }}>
            {`${sample.her}، `}
            <span className="font-normal">{digits(sample.herAge)}</span>
          </span>
          <Verified look={look} size={23} />
        </span>
        <span className="flex items-center gap-2 text-[14px] leading-[22px] font-bold">
          <span className="size-2.5 rounded-full bg-[#38D07E]" />
          {app.chat_online}
          <span className="font-normal opacity-90">{sample.herPlace}</span>
        </span>
        <span className="mt-2.5 flex gap-2">
          <Fact glyph="endless" text={app.profile_view_intention_serious} />
          <Fact glyph="height" text={said.profile_fact_cm(170)} />
          <Fact glyph="common" text={said.deck_fact_both(sample.coffee)} shared />
        </span>
        <span className="mt-4.5 flex items-center justify-center gap-9.5">
          <span className="grid size-16 place-items-center rounded-full" style={{ background: 'var(--l-likefill)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .4)' }}>
            <Glyph name="heart" size={30} />
          </span>
          <span className="grid size-17.5 place-items-center rounded-full" style={{ background: 'color-mix(in srgb, #8b5cf6 84%, transparent)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .4)' }}>
            <Glyph name="messageSolid" size={31} />
          </span>
          <span className="grid size-16 place-items-center rounded-full" style={{ ...GLASS, background: 'rgb(16 14 22 / .6)' }}>
            <Glyph name="close" size={27} />
          </span>
        </span>
      </div>
      <TabBar values={values} look={look} at="discover" overPhoto />
    </>
  );
}

function Fact({ glyph, text, shared = false }: { glyph: 'endless' | 'height' | 'common'; text: string; shared?: boolean }) {
  return (
    <span className="flex h-7.5 items-center gap-1.5 rounded-full px-3" style={{ background: shared ? 'color-mix(in srgb, #6d35de 88%, transparent)' : 'rgb(255 255 255 / .16)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .22)' }}>
      <Glyph name={glyph} size={16} />
      <Words role="caption" ink="inherit">
        {text}
      </Words>
    </span>
  );
}
