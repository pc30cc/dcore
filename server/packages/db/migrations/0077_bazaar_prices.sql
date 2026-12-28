-- 0077 — Cafe Bazaar's price list and larger message packs. Every product
-- stays off until it exists in the store's console with the same price: the
-- apps show the store's own price, list_price_* is the panel's copy (IRR
-- minor units: toman x 1000). A price or a limit the panel already changed
-- is kept.

UPDATE plan_features SET value = '10'
 WHERE feature = 'daily_dm' AND value = '3'
   AND plan_id = (SELECT id FROM plans WHERE key = 'plus');

INSERT INTO store_products (store, kind, grant_item, grant_qty, product_id, sort)
VALUES (2, 2, 4, 30, 'cons.dm.30', 61), (2, 2, 4, 100, 'cons.dm.100', 62)
ON CONFLICT ON CONSTRAINT store_products_key DO NOTHING;

UPDATE store_products sp
   SET list_price_minor = v.toman * 1000, list_currency = 'IRR', updated_at = now()
  FROM (VALUES
    ('sub.plus.1m',     89000::bigint),
    ('sub.plus.3m',    219000),
    ('sub.premium.1m', 149000),
    ('sub.premium.3m', 369000),
    ('sub.premium.6m', 599000),
    ('cons.dm.30',      39000),
    ('cons.dm.100',     99000)
  ) AS v (product_id, toman)
 WHERE sp.store = 2 AND sp.product_id = v.product_id AND sp.list_price_minor IS NULL;
