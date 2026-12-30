import { createHash } from 'node:crypto';
import {
  ADMIN_CONFIG_BOUNDS,
  appConfigSchemas,
  collectionFieldProblem,
  collectionOptionProblem,
  type AdminConfigKey,
  type AdminFieldCode,
  type AppConfig,
  type CollectionFieldProblem,
  type CollectionFieldView,
  type CollectionOptionProblem,
} from '@app/shared';
import type { z } from 'zod';
import { fieldInvalid } from './problems.js';

/**
 * The admin panel's rules for the app_config keys it writes, beyond the
 * stored schemas (which stay as they are, so values already stored keep
 * loading): bounds, legal versions that only go up, no test SMS provider in
 * production, an Explore collection's field and options as the field
 * catalogue has them. Each refusal is a 422 `field_invalid` naming the field
 * (`/value/...`) and the admin field code. The bounds are checked on the
 * value as sent, before its schema: where a stored schema has a range of its
 * own (the same or wider), a number outside the bounds still answers
 * `out_of_range` at its field, never the schema's `invalid`.
 */

/** JSON with object keys sorted at every level: one text per value, whatever order it was written in. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The version of a stored value (a missing row has one too). */
export function settingsVersion(value: unknown, salt = 'v'): string {
  return createHash('sha256').update(salt).update('\u0000').update(stableJson(value)).digest('base64url').slice(0, 22);
}

const pointerOf = (path: readonly PropertyKey[]) => `/value${path.map((p) => `/${String(p)}`).join('')}`;

interface Range {
  readonly min: number;
  readonly max: number;
}

/** The numbers each key's bounds hold: their paths into the value and their ranges. */
function boundedNumbers(key: AdminConfigKey): readonly (readonly [path: readonly string[], range: Range])[] {
  const name: AdminConfigKey = key;
  switch (name) {
    case 'app.min_version':
      return (['cafe_bazaar', 'google_play'] as const).flatMap((store) =>
        (['required', 'recommended'] as const).map((field) => [[store, field], { min: 0, max: ADMIN_CONFIG_BOUNDS.versionCodeMax }] as const),
      );
    case 'retention.message_requests_days':
    case 'retention.unsent_body_hours':
    case 'retention.report_evidence_days':
    case 'retention.unmatched_messages_days':
    case 'retention.deleted_account_days':
    case 'retention.support_closed_days':
      return [[[], ADMIN_CONFIG_BOUNDS.retention[name]]];
    case 'legal.versions':
      return (['terms', 'privacy', 'guidelines'] as const).map((field) => [[field], { min: 1, max: ADMIN_CONFIG_BOUNDS.legalVersionMax }] as const);
    case 'limits.rates':
      return (Object.keys(ADMIN_CONFIG_BOUNDS.limits) as (keyof typeof ADMIN_CONFIG_BOUNDS.limits)[]).map((field) => [[field], ADMIN_CONFIG_BOUNDS.limits[field]] as const);
    case 'safety.hide':
      return (['per_day', 'max'] as const).map((field) => [[field], ADMIN_CONFIG_BOUNDS.hiddenContacts[field]] as const);
    case 'chat.gif':
      return [[['dailySearchCap'], ADMIN_CONFIG_BOUNDS.gifDailySearchCap]];
    case 'chat.view_once_days':
      return [[[], ADMIN_CONFIG_BOUNDS.viewOnceDays]];
    case 'chat.nudge':
      return [[['afterHours'], ADMIN_CONFIG_BOUNDS.nudgeAfterHours]];
    case 'deck.quick_pass_ms':
      return [[[], ADMIN_CONFIG_BOUNDS.quickPassMs]];
    case 'photos.rules':
      return [[['alert_minutes'], ADMIN_CONFIG_BOUNDS.photoAlertMinutes]];
    case 'profile.video':
      return [[['maxSeconds'], ADMIN_CONFIG_BOUNDS.profileVideoMaxSeconds]];
    case 'profile.face_check':
      return [[['keep_days'], ADMIN_CONFIG_BOUNDS.faceCheckKeepDays]];
    case 'spam':
      return [
        [['likeBurst', 'minSwipes'], ADMIN_CONFIG_BOUNDS.spam.likeBurstMinSwipes],
        [['likeBurst', 'ratio'], ADMIN_CONFIG_BOUNDS.spam.likeBurstRatio],
        [['copied', 'conversations'], ADMIN_CONFIG_BOUNDS.spam.copiedConversations],
        [['earlyLinks', 'conversations'], ADMIN_CONFIG_BOUNDS.spam.earlyLinksConversations],
        [['earlyLinks', 'hours'], ADMIN_CONFIG_BOUNDS.spam.earlyLinksHours],
        [['sharedDevice', 'accounts'], ADMIN_CONFIG_BOUNDS.spam.sharedDeviceAccounts],
        [['sharedDevice', 'days'], ADMIN_CONFIG_BOUNDS.spam.sharedDeviceDays],
      ];
    // system
    case 'crash.reports':
      return [
        [['per_day'], ADMIN_CONFIG_BOUNDS.crashReports.perDay],
        [['keep_days'], ADMIN_CONFIG_BOUNDS.crashReports.keepDays],
      ];
    case 'news.settings':
      return [[['check_minutes'], ADMIN_CONFIG_BOUNDS.news.checkMinutes]];
    default:
      return [];
  }
}

function at(value: unknown, path: readonly string[]): unknown {
  let node = value;
  for (const segment of path) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

/** The key's bounds on the value as sent: a number outside them answers `out_of_range` at its field; anything else is left to the schema. */
function checkBounds(key: AdminConfigKey, value: unknown): void {
  for (const [path, range] of boundedNumbers(key)) {
    const found = at(value, path);
    if (typeof found === 'number') bound(pointerOf(path), found, range);
  }
}

/** Checks the key's bounds, then parses the value with its schema; the first issue answers 422 at its field. */
export function parseConfigValue<K extends AdminConfigKey>(key: K, value: unknown): AppConfig[K] {
  checkBounds(key, value);
  const schema = appConfigSchemas[key] as z.ZodType;
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data as AppConfig[K];
  const issue = parsed.error.issues[0]!;
  if (key === 'app.min_version' && issue.code === 'custom' && issue.path.length === 1) {
    throw fieldInvalid(`${pointerOf(issue.path)}/recommended`, 'below_required', 'The suggested version cannot be below the required one.');
  }
  throw fieldInvalid(pointerOf(issue.path), 'invalid', 'This value is not valid.');
}

function bound(pointer: string, value: number, range: Range): void {
  if (value < range.min || value > range.max) throw fieldInvalid(pointer, 'out_of_range', `Use a number from ${range.min} to ${range.max}.`);
}

function refuse(pointer: string, code: AdminFieldCode, message: string): never {
  throw fieldInvalid(pointer, code, message);
}

const COLLECTION_FIELD_TEXT: Readonly<Record<CollectionFieldProblem, string>> = {
  unknown_field: 'No profile field has this key.',
  field_not_choice: 'A collection is made from a single or multiple choice field.',
  field_private: 'A private field cannot make a collection.',
  field_sensitive: 'A sensitive field cannot make a collection.',
  field_off: 'This field is turned off.',
};

const COLLECTION_OPTION_TEXT: Readonly<Record<CollectionOptionProblem, string>> = {
  unknown_option: 'The field has no such option.',
  option_off: 'This option is turned off.',
};

export interface ConfigRuleOptions {
  production: boolean;
  /** The field catalogue by key (an Explore collection's field is checked against it). */
  field?: (key: string) => CollectionFieldView | undefined;
}

/** The key's own rules beyond its bounds (which {@link parseConfigValue} checked); `before` is the stored value (null when none parses). */
export function checkConfigRules<K extends AdminConfigKey>(key: K, before: AppConfig[K] | null, after: AppConfig[K], options: ConfigRuleOptions): void {
  const name: AdminConfigKey = key;
  switch (name) {
    case 'explore.collections': {
      // Every collection, saved before or not: a field changed in the catalogue since stops the save until it is fixed.
      const value = after as AppConfig['explore.collections'];
      value.forEach((collection, i) => {
        const field = options.field?.(collection.field);
        const problem = collectionFieldProblem(field);
        if (problem || !field) refuse(`/value/${i}/field`, problem ?? 'unknown_field', COLLECTION_FIELD_TEXT[problem ?? 'unknown_field']);
        collection.options.forEach((option, j) => {
          const optionProblem = collectionOptionProblem(field, option);
          if (optionProblem) refuse(`/value/${i}/options/${j}`, optionProblem, COLLECTION_OPTION_TEXT[optionProblem]);
        });
      });
      return;
    }
    case 'legal.versions': {
      const value = after as AppConfig['legal.versions'];
      const was = before as AppConfig['legal.versions'] | null;
      for (const name of ['terms', 'privacy', 'guidelines'] as const) {
        if (was && value[name] < was[name]) refuse(`/value/${name}`, 'version_lowered', 'A version can only go up.');
      }
      return;
    }
    case 'safety.child_safety_contact': {
      const value = after as AppConfig['safety.child_safety_contact'];
      if (value.name !== null && (value.name.trim().length === 0 || [...value.name].length > ADMIN_CONFIG_BOUNDS.contactNameMax)) {
        refuse('/value/name', 'out_of_range', `Use 1 to ${ADMIN_CONFIG_BOUNDS.contactNameMax} characters.`);
      }
      return;
    }
    case 'auth.sms_routing': {
      if (!options.production) return;
      const value = after as AppConfig['auth.sms_routing'];
      value.routes.forEach((route, i) =>
        route.providers.forEach((name, j) => {
          if (name === 'fake') refuse(`/value/routes/${i}/providers/${j}`, 'fake_provider', 'The test provider is never used in production.');
        }),
      );
      value.default.forEach((name, j) => {
        if (name === 'fake') refuse(`/value/default/${j}`, 'fake_provider', 'The test provider is never used in production.');
      });
      return;
    }
    default:
      return;
  }
}
