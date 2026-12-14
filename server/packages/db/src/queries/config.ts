import { z } from 'zod';
import { one, sql } from '../query.js';
import { defineQuery } from './define.js';

/**
 * Everything a process keeps of the run-time configuration, in one
 * statement: app_config, the active brand's overrides, the panel's strings,
 * the field and prompt catalogues, plans and their features, banned terms,
 * feature flags, the store catalogue, the storage pool's members (no
 * secret) and the live announcements. Read at start-up and after
 * `cfg:changed`, never on a request path.
 */

const i18n = z.record(z.string(), z.unknown());

const fieldOption = z.looseObject({
  id: z.number().int().min(1).max(255),
  i18n: i18n.optional(),
  active: z.boolean().optional(),
});

export const configSnapshotSchema = z.object({
  appConfig: z.record(z.string(), z.unknown()),
  brand: z.object({ id: z.number().int(), key: z.string(), config: z.record(z.string(), z.unknown()) }).nullable(),
  strings: z.array(z.object({ brandId: z.number().int(), locale: z.string(), key: z.string(), value: z.string() })),
  fields: z.array(
    z.object({
      id: z.number().int().positive(),
      key: z.string(),
      type: z.number().int().min(1).max(5),
      sort: z.number().int(),
      filterSlot: z.number().int().nullable(),
      maxChoices: z.number().int().nullable(),
      active: z.boolean(),
      required: z.boolean(),
      public: z.boolean(),
      filterable: z.boolean(),
      premiumFilter: z.boolean(),
      sensitive: z.boolean(),
      discoveryColumn: z.string().nullable(),
      i18n,
      options: z.array(fieldOption).nullable(),
      numMin: z.number().int().nullable(),
      numMax: z.number().int().nullable(),
      unit: z.string().nullable(),
      /** Answers of people without the sensitive-fields consent are still to be deleted. */
      purge: z.boolean(),
    }),
  ),
  prompts: z.array(
    z.object({ id: z.number().int().positive(), kind: z.number().int().min(1).max(2), sort: z.number().int(), active: z.boolean(), i18n }),
  ),
  /** Every plan, archived ones too (a plan off sale still serves who holds it). */
  plans: z.array(
    z.object({
      id: z.number().int(),
      key: z.string(),
      rank: z.number().int(),
      sort: z.number().int(),
      active: z.boolean(),
      archivedAtMs: z.number().int().nullable(),
      badge: z.number().int().min(0).max(3),
      names: i18n,
      descriptions: i18n,
      features: z.record(z.string(), z.union([z.number(), z.boolean()])),
    }),
  ),
  bannedTerms: z.array(
    z.object({
      id: z.number().int(),
      matchKind: z.number().int().min(1).max(3),
      severity: z.number().int().min(1).max(3),
      scope: z.number().int().min(1).max(31),
      locale: z.string().nullable(),
      term: z.string(),
    }),
  ),
  flags: z.array(
    z.object({ key: z.string(), enabled: z.boolean(), rolloutPct: z.number().int().min(0).max(100), rules: z.record(z.string(), z.unknown()) }),
  ),
  /** The store catalogue, inactive rows included (a product no longer sold still names what its buyers hold). */
  storeProducts: z.array(
    z.object({
      id: z.number().int().positive(),
      store: z.number().int().min(1).max(3),
      kind: z.number().int().min(1).max(2),
      planId: z.number().int().nullable(),
      period: z.string().nullable(),
      item: z.number().int().min(1).max(4).nullable(),
      quantity: z.number().int().positive().nullable(),
      productId: z.string(),
      basePlanId: z.string().nullable(),
      badge: z.number().int().min(0).max(3),
      sort: z.number().int(),
      active: z.boolean(),
      listPriceMinor: z.number().int().nonnegative().nullable(),
      listCurrency: z.string().nullable(),
    }),
  ),
  /**
   * The storage pool as the API keeps it (migration 0042): the revision, the
   * primary and the members that are not removed, by codes, with their names.
   * Never a secret, a data key, a certificate, a location or a fingerprint:
   * the API never opens a member, and the worker reads its own view
   * (`storageConfig`).
   */
  storage: z.object({
    rev: z.number().int().positive(),
    primaryId: z.number().int().nonnegative(),
    members: z.array(
      z.object({
        id: z.number().int().nonnegative(),
        kind: z.number().int().min(1).max(2),
        preset: z.number().int().min(1).max(4),
        status: z.number().int().min(1).max(5),
        encrypt: z.boolean(),
        copies: z.number().int().min(1).max(2),
        /** The name the panel shows (the dashboard's lines and audit rows of jobs added without a read). */
        name: z.string(),
        everOn: z.boolean(),
        /** An old place of the deployment store (location source env-old): no credentials. */
        retired: z.boolean(),
      }),
    ),
  }),
  /** The published announcements not past their end (at most 10, by the cap's trigger and the read's limit). */
  announcements: z.array(
    z.object({
      id: z.number().int().positive(),
      kind: z.number().int(),
      store: z.number().int().nullable(),
      texts: z.record(z.string(), z.unknown()),
      link: z.record(z.string(), z.unknown()).nullable(),
      audience: z.record(z.string(), z.unknown()),
      startsAtMs: z.number().int(),
      endsAtMs: z.number().int(),
      dismissible: z.boolean(),
    }),
  ),
});
export type ConfigSnapshotRows = z.infer<typeof configSnapshotSchema>;

export const configSnapshot = defineQuery({ name: 'config.snapshot', statements: 1 }, async (db): Promise<ConfigSnapshotRows> => {
  const row = await one<{ snapshot: unknown }>(
    db,
    sql`
SELECT jsonb_build_object(
  'appConfig', (SELECT coalesce(jsonb_object_agg(c.key, c.value), '{}'::jsonb) FROM app_config c),
  'brand', (SELECT jsonb_build_object('id', b.id, 'key', b.key, 'config', b.config) FROM brands b WHERE b.is_active),
  'strings', (SELECT coalesce(jsonb_agg(jsonb_build_object('brandId', s.brand_id, 'locale', s.locale, 'key', s.key, 'value', s.value)
                                         ORDER BY s.brand_id, s.locale, s.key), '[]'::jsonb)
                FROM i18n_strings s
               WHERE s.brand_id = 0 OR s.brand_id IN (SELECT b.id FROM brands b WHERE b.is_active)),
  'fields', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', f.id, 'key', f.key, 'type', f.type, 'sort', f.sort, 'filterSlot', f.filter_slot,
                 'maxChoices', f.max_choices, 'active', f.is_active, 'required', f.is_required, 'public', f.is_public,
                 'filterable', f.is_filterable, 'premiumFilter', f.is_premium_filter, 'sensitive', f.is_sensitive,
                 'discoveryColumn', f.discovery_column, 'i18n', f.i18n, 'options', f.options,
                 'numMin', f.num_min, 'numMax', f.num_max, 'unit', f.unit, 'purge', f.purge_unconsented)
               ORDER BY f.sort, f.id), '[]'::jsonb)
               FROM profile_field_defs f),
  'prompts', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'sort', p.sort, 'active', p.is_active, 'i18n', p.i18n)
                ORDER BY p.sort, p.id), '[]'::jsonb)
                FROM prompt_defs p),
  'plans', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.id, 'key', p.key, 'rank', p.rank, 'sort', p.sort, 'active', p.is_active,
                 'archivedAtMs', (extract(epoch FROM p.archived_at) * 1000)::bigint, 'badge', p.badge,
                 'names', p.names, 'descriptions', p.descriptions,
                 'features', (SELECT coalesce(jsonb_object_agg(f.feature, f.value), '{}'::jsonb) FROM plan_features f WHERE f.plan_id = p.id))
               ORDER BY p.rank), '[]'::jsonb)
              FROM plans p),
  'bannedTerms', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'id', t.id, 'matchKind', t.match_kind, 'severity', t.severity, 'scope', t.scope, 'locale', t.locale, 'term', t.term)
                    ORDER BY t.id), '[]'::jsonb)
                    FROM banned_terms t WHERE t.is_active),
  'flags', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', g.key, 'enabled', g.is_enabled, 'rolloutPct', g.rollout_pct, 'rules', g.rules)
              ORDER BY g.key), '[]'::jsonb)
              FROM feature_flags g),
  'storeProducts', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'id', p.id, 'store', p.store, 'kind', p.kind, 'planId', p.plan_id, 'period', p.period,
                        'item', p.grant_item, 'quantity', p.grant_qty, 'productId', p.product_id, 'basePlanId', p.base_plan_id,
                        'badge', p.badge, 'sort', p.sort, 'active', p.is_active,
                        'listPriceMinor', p.list_price_minor, 'listCurrency', p.list_currency)
                      ORDER BY p.store, p.sort, p.id), '[]'::jsonb)
                      FROM store_products p),
  'storage', (SELECT jsonb_build_object(
                  'rev', sp.rev, 'primaryId', sp.primary_id,
                  'members', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                  'id', m.id, 'kind', m.kind, 'preset', m.preset, 'status', m.status,
                                  'encrypt', m.encrypt, 'copies', m.copies, 'name', m.name, 'everOn', m.ever_on,
                                  'retired', coalesce(m.location->>'source' = 'env-old', false))
                                ORDER BY m.id), '[]'::jsonb)
                                FROM storage_members m WHERE m.status <> 4))
                FROM storage_pool sp WHERE sp.id = 1),
  'announcements', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'id', n.id, 'kind', n.kind, 'store', n.store, 'texts', n.texts, 'link', n.link, 'audience', n.audience,
                        'startsAtMs', floor(extract(epoch FROM n.starts_at) * 1000)::bigint,
                        'endsAtMs', floor(extract(epoch FROM n.ends_at) * 1000)::bigint, 'dismissible', n.dismissible)
                      ORDER BY n.starts_at DESC, n.id DESC), '[]'::jsonb)
                      FROM (SELECT * FROM announcements WHERE status = 2 AND ends_at > now() ORDER BY ends_at LIMIT 10) n)
) AS snapshot`,
  );
  return configSnapshotSchema.parse(row.snapshot);
});
