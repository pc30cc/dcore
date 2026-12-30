import type { ControlValues, LinksValue } from '@app/shared';
import type { CSSProperties } from 'react';
import { pageGlyphs, type GlyphName } from '../glyphs';
import type { LookName } from '../look';
import { Glyph, Spot, Words } from '../pieces';
import { TabBar } from '../TabBar';
import { app, said, sample } from '../words';

type Tint = 'violet' | 'rose' | 'sand' | 'mint' | 'sky' | 'quiet';
type Page = keyof typeof pageGlyphs;

interface SettingsLine {
  glyph: GlyphName;
  tint: Tint;
  text: string;
  value?: string;
  danger?: true;
  /** What is done at once has no arrow. */
  plain?: true;
}

const groups: readonly (readonly SettingsLine[])[] = [
  [
    { glyph: 'profile', tint: 'violet', text: app.settings_account },
    { glyph: 'crown', tint: 'sand', text: app.me_plan, value: sample.plan },
    { glyph: 'rotate', tint: 'mint', text: app.settings_restore_purchases, plain: true },
  ],
  [
    { glyph: 'question', tint: 'sky', text: app.settings_help },
    { glyph: 'paper', tint: 'mint', text: app.settings_legal },
  ],
  [
    { glyph: 'signOut', tint: 'quiet', text: app.action_sign_out, plain: true },
    { glyph: 'trash', tint: 'quiet', text: app.settings_delete, plain: true, danger: true },
  ],
];

/** The colour each page's button wears in the app. */
const pages: Readonly<Record<Page, { tint: Tint; name: string }>> = {
  instagram: { tint: 'rose', name: app.settings_page_instagram },
  telegram: { tint: 'sky', name: app.settings_page_telegram },
  bale: { tint: 'mint', name: app.settings_page_bale },
  eitaa: { tint: 'sand', name: app.settings_page_eitaa },
  rubika: { tint: 'violet', name: app.settings_page_rubika },
  x: { tint: 'quiet', name: app.settings_page_x },
  aparat: { tint: 'rose', name: app.settings_page_aparat },
  website: { tint: 'sky', name: app.settings_page_website },
};

const tintStyle = (tint: Tint): CSSProperties => (tint === 'quiet' ? { background: 'var(--l-surface3)', color: 'var(--l-text2)' } : { background: `var(--l-tint${tint})`, color: `var(--l-tint${tint}-ink)` });

/** Settings scrolled to its end, where the app says where else it is. */
export function SettingsScene({ values, look }: { values: ControlValues; look: LookName }) {
  return (
    <>
      <div data-scroll="" className="absolute inset-0 overflow-y-auto overscroll-contain pt-24 pb-28 [scrollbar-width:none]" style={{ background: 'var(--l-bg)' }}>
        <div className="grid gap-3 px-5">
          {groups.map((group) => (
            <div key={group[0]!.text} className="px-4" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' }}>
              {group.map((line, i) => (
                <Row key={line.text} {...line} first={i === 0} />
              ))}
            </div>
          ))}
          <OwnPages given={(values['brand.links'] ?? null) as LinksValue | null} />
          <Words role="caption" ink="text3" className="text-center">
            {said.settings_version(sample.version)}
          </Words>
        </div>
      </div>
      <div className="absolute inset-x-0 top-0 grid h-21 items-end justify-items-center pb-3" style={{ background: 'var(--l-bg)', boxShadow: 'inset 0 -1px 0 var(--l-line)' }}>
        <Words role="h3">{app.settings_title}</Words>
      </div>
      <TabBar values={values} look={look} at="settings" />
    </>
  );
}

function Row({ glyph, tint, text, value, danger, plain, first }: SettingsLine & { first: boolean }) {
  return (
    <span className="flex h-14 items-center gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-[11px]" style={tintStyle(tint)}>
        <Glyph name={glyph} size={17} />
      </span>
      <span className="flex h-full min-w-0 flex-1 items-center gap-2.5" style={first ? {} : { boxShadow: 'inset 0 1px 0 var(--l-line)' }}>
        <Words role="bodystrong" ink="inherit" className="min-w-0 flex-1" style={{ color: danger ? 'var(--l-error)' : 'var(--l-text)' }}>
          {text}
        </Words>
        {value !== undefined && (
          <Words role="bodysm" ink="text3">
            {value}
          </Words>
        )}
        {plain !== true && <Glyph name="chevron" size={18} style={{ color: 'var(--l-text3)', opacity: 0.72 }} />}
      </span>
    </span>
  );
}

/** Where they will stand is kept with empty places until the first of them is given. */
function OwnPages({ given }: { given: LinksValue | null }) {
  const shown = (Object.keys(pageGlyphs) as Page[]).filter((page) => given?.[page] !== undefined);
  return (
    <Spot id="brand.links" round={20} reach={4} className="mx-auto w-fit px-3 pt-3 pb-1">
      <Words role="bodysm" ink="text3" className="text-center" style={shown.length === 0 ? { opacity: 0.5 } : {}}>
        {app.settings_follow}
      </Words>
      <span className="mx-auto mt-2.5 flex max-w-[304px] flex-wrap justify-center gap-x-1 gap-y-3">
        {shown.length === 0
          ? [0, 1, 2].map((i) => <span key={i} className="mx-3.5 size-12 rounded-full border-[1.5px] border-dashed" style={{ borderColor: 'var(--l-linestrong)' }} />)
          : shown.map((page) => (
              <span key={page} className="grid w-[72px] justify-items-center gap-1.5 animate-in fade-in-0 zoom-in-90">
                <span className="grid size-12 place-items-center rounded-full" style={tintStyle(pages[page].tint)}>
                  <Glyph name={pageGlyphs[page]} size={22} />
                </span>
                <Words role="caption" ink="text2">
                  {pages[page].name}
                </Words>
              </span>
            ))}
      </span>
    </Spot>
  );
}

/** The app's small question for a rating, over the page it was opened with. */
export function RatePrompt() {
  return (
    <Spot
      id="rating.ask"
      round={26}
      reach={4}
      className="absolute inset-x-5 z-20 flex min-h-13 animate-in items-center gap-3 ps-5 pe-5 duration-240 ease-enter fade-in-0 slide-in-from-bottom-3"
      style={{ position: 'absolute', bottom: 'calc(var(--l-tabbarh) + 22px)', borderRadius: 26, background: 'var(--l-inverse)', boxShadow: 'var(--l-raisedshadow)' }}
    >
      <Words role="labelsm" ink="inherit" className="min-w-0 flex-1" style={{ color: 'var(--l-oninverse)' }}>
        {said.rating_prompt(sample.store)}
      </Words>
      <Words role="chipstrong" ink="inherit" style={{ color: 'var(--l-inverseaction)' }}>
        {app.rating_prompt_action}
      </Words>
    </Spot>
  );
}
