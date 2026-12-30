import { ownValue, shownParts, type ControlValues, type OrderValue } from '@app/shared';
import { cn } from '@/lib/utils';
import type { GlyphName } from './glyphs';
import type { LookName } from './look';
import { Flow, Glyph, Spot, Words } from './pieces';
import { app, digits } from './words';
import { effectsOf } from './effects';

export type Tab = 'home' | 'discover' | 'likes' | 'chats' | 'settings';

const tabs: Readonly<Record<Tab, { name: string; glyph: GlyphName; solid: GlyphName }>> = {
  home: { name: app.tab_home, glyph: 'home', solid: 'homeSolid' },
  discover: { name: app.tab_discover, glyph: 'discover', solid: 'discoverSolid' },
  likes: { name: app.tab_likes, glyph: 'heartLine', solid: 'heart' },
  chats: { name: app.tab_chats, glyph: 'chat', solid: 'chatSolid' },
  settings: { name: app.tab_settings, glyph: 'settings', solid: 'settingsSolid' },
};

/** The app's bottom bar in the order the panel gives it, glass over a photo and light over a page; where the panel wants less shine it is plain, as on the phones that cannot blur. */
export function TabBar({ values, look, at, overPhoto = false }: { values: ControlValues; look: LookName; at: Tab; overPhoto?: boolean }) {
  const order = shownParts((values['tabs.order'] ?? ownValue('tabs.order')) as OrderValue);
  const glass = effectsOf(values) === 'full';
  const blur = glass ? 'blur(14px) saturate(1.2)' : undefined;
  return (
    <Spot
      id="tabs.order"
      also={{ id: 'look.effects' }}
      round={32}
      reach={4}
      className="absolute inset-x-3.5 bottom-3.5 z-10"
      style={{
        height: 'var(--l-tabbarh)',
        borderRadius: 'var(--l-tabbarr)',
        padding: 'var(--l-tabbarpad)',
        background: overPhoto ? (glass ? 'var(--l-tabbarfillphoto)' : 'var(--l-photochipfill)') : glass ? 'color-mix(in srgb, var(--l-tabbarfill) 80%, transparent)' : 'var(--l-tabbarfill)',
        boxShadow: overPhoto ? 'inset 0 0 0 1px var(--l-glassline)' : 'inset 0 0 0 1px var(--l-tabbarline), var(--l-tabbarshadow)',
        ...(blur !== undefined && { backdropFilter: blur, WebkitBackdropFilter: blur }),
      }}
    >
      <Flow className="relative flex size-full">
        {order.map((id) => {
          const tab = tabs[id as Tab];
          const on = id === at;
          return (
            <div key={id} data-flow={id} className="min-w-0 flex-1">
              <Spot
                id="tabs.order"
                part={id}
                round={27}
                reach={1}
                className="grid h-full place-content-center justify-items-center gap-0.5"
                style={{ borderRadius: 'var(--l-tabr)', background: on ? (overPhoto ? 'var(--l-tabactivefillphoto)' : 'var(--l-tabactivefill)') : undefined, color: on ? (overPhoto ? 'var(--l-tabactivecolorphoto)' : 'var(--l-tabactivecolor)') : overPhoto ? 'var(--l-tabcolorphoto)' : 'var(--l-tabcolor)' }}
              >
                <span className="relative">
                  {on && !overPhoto ? <Glyph name={tab.solid} size={22} paint={{ look, token: 'tabactiveicon' }} /> : <Glyph name={on ? tab.solid : tab.glyph} size={22} />}
                  {id === 'likes' && !on && (
                    <span className="absolute -start-3 -top-1.5 grid size-[18px] place-items-center rounded-full text-[11px] leading-none font-bold" style={{ background: 'var(--l-badgefill)', color: 'var(--l-onbadge)' }}>
                      {digits(3)}
                    </span>
                  )}
                </span>
                <Words role="caption" ink="inherit" className={cn('text-center', on && 'font-bold')} style={{ font: `${on ? 700 : 500} 11px/16px var(--font-ui)` }}>
                  {tab.name}
                </Words>
              </Spot>
            </div>
          );
        })}
      </Flow>
    </Spot>
  );
}
