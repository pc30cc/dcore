import type { ControlValues } from '@app/shared';
import type { ReactNode } from 'react';
import type { GlyphName } from '../glyphs';
import type { LookName } from '../look';
import { Disc, Glyph, Spot, Words } from '../pieces';
import { app, said } from '../words';
import { SettingsScene } from './SettingsScene';

/** «حریم خصوصی و ایمنی» over Settings, where the way to «پنهان از آشناها» stands while there is such a list. */
export function PrivacyScene({ values, look }: { values: ControlValues; look: LookName }) {
  return (
    <>
      <SettingsScene values={values} look={look} />
      <div className="absolute inset-0 z-20" style={{ background: 'var(--l-scrim)' }} />
      <div className="absolute inset-x-0 bottom-0 z-20 px-5 pb-7" style={{ borderStartStartRadius: 'var(--l-rsheet)', borderStartEndRadius: 'var(--l-rsheet)', background: 'var(--l-surfacesheet)' }}>
        <span className="mx-auto mt-2.5 block h-1 w-9 rounded-full" style={{ background: 'var(--l-linestrong)' }} />
        <div className="flex h-15 items-center justify-between">
          <Words role="h2">{app.settings_privacy}</Words>
          <Disc glyph="close" size={34} icon={16} style={{ background: 'var(--l-surface2)', color: 'var(--l-text2)' }} />
        </div>
        <Row glyph="eyeOff" tint="tintviolet" text={app.settings_incognito} line={app.settings_incognito_about} end={<Toggle on={false} />} first />
        <Row glyph="person" tint="tintsky" text={app.settings_show_age} end={<Toggle on />} />
        <Row glyph="pin" tint="tintmint" text={app.settings_show_distance} end={<Toggle on />} />
        <Row glyph="clock" tint="tintsand" text={app.settings_show_online} end={<Toggle on />} />
        <Row glyph="cake" tint="tintrose" text={app.settings_show_birthday} line={app.settings_show_birthday_about} end={<Toggle on={false} />} />
        <Row glyph="moon" tint="tintviolet" text={app.settings_snooze} line={app.settings_snooze_about} end={<Toggle on={false} />} />
        {values['safety.hide'] !== false && (
          <Spot id="safety.hide" round={14} reach={5} className="animate-in fade-in-0">
            <Row glyph="personOff" tint="tintmint" text={app.hide_title} line={app.hide_entry_line} end={<Onward value={said.hide_numbers(3)} />} />
          </Spot>
        )}
        <Row glyph="block" tint="tintrose" text={app.blocked_title} end={<Onward />} />
        <Row glyph="shield" tint="tintsky" text={app.standing_title} end={<Onward />} />
      </div>
    </>
  );
}

function Row({ glyph, tint, text, line, end, first = false }: { glyph: GlyphName; tint: string; text: string; line?: string; end: ReactNode; first?: boolean }) {
  return (
    <span className="flex items-stretch gap-3">
      <Disc glyph={glyph} size={32} icon={17} className="my-3 self-center rounded-[11px]" style={{ background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }} />
      <span className="flex min-w-0 flex-1 items-center gap-3 py-2.5" style={first ? {} : { boxShadow: 'inset 0 1px 0 var(--l-line)' }}>
        <span className="min-w-0 flex-1">
          <Words role="bodystrong">{text}</Words>
          {line !== undefined && (
            <Words role="bodysm" ink="text2" className="text-balance">
              {line}
            </Words>
          )}
        </span>
        {end}
      </span>
    </span>
  );
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span className="flex h-8 w-13 shrink-0 items-center rounded-full p-[3px]" style={{ justifyContent: on ? 'flex-end' : 'flex-start', background: on ? 'var(--l-switchon)' : 'var(--l-switchoff)' }}>
      <span className="size-[26px] rounded-full" style={{ background: 'var(--l-switchthumb)' }} />
    </span>
  );
}

function Onward({ value }: { value?: string }) {
  return (
    <span className="flex shrink-0 items-center gap-2" style={{ color: 'var(--l-text3)' }}>
      {value !== undefined && (
        <Words role="bodysm" ink="inherit">
          {value}
        </Words>
      )}
      <Glyph name="chevron" size={18} style={{ opacity: 0.72 }} />
    </span>
  );
}
