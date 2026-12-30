-- 0105 - A plan that gives less is a new plan, and the price a store showed.
--
-- What somebody paid for never gets smaller: the panel refuses to lower a
-- plan while people hold it who paid for it, and offers a new plan for the
-- buyers to come instead.
--
-- - plans.replaced_by: the plan that is sold instead of this one. It is set
--   when the new plan is made; this one stays on sale until the first
--   product of the new one is turned on, and is archived in that same
--   transaction, so there is no moment with nothing to buy. Whoever holds
--   this plan keeps it, renewals included.
-- - store_purchases.shown_price_minor, shown_currency: the price the store
--   showed in the app at the purchase, when the app said it. A hint for the
--   panel (the price in the store's console differs from the list price
--   here), never an amount that counts: those are in store_events.
-- - store_products.list_price_at: when the list price was last changed in
--   the panel, so only purchases after it are held against it.
-- - store_purchases_paid_idx: who holds a plan they paid for, and until
--   when, by product. A purchase that ended leaves it, so it stays as small
--   as the number of holders.
-- - store_purchases_shown_idx: the latest purchases of a product that name a
--   price.
--
-- After launch both indexes are built CONCURRENTLY by hand first (the
-- runner's rule), which leaves these IF NOT EXISTS with nothing to do.
-- Nothing is rewritten: the new columns are nullable. A second run changes
-- nothing.

-- ─── plans ────────────────────────────────────────────────────────────────
ALTER TABLE plans ADD COLUMN IF NOT EXISTS replaced_by smallint REFERENCES plans (id);
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_replaced_by;
-- The free plan is everyone's baseline: it is not sold, so nothing is sold instead of it.
ALTER TABLE plans ADD CONSTRAINT plans_replaced_by CHECK (replaced_by IS NULL OR (replaced_by <> id AND key <> 'free'));

COMMENT ON COLUMN plans.replaced_by IS
  'The plan sold instead of this one ("from now on"): while archived_at is NULL it waits, and this plan is still sold; the first product of it that is turned on archives this one. Cleared when this plan is brought back.';

-- ─── store_products ───────────────────────────────────────────────────────
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS list_price_at timestamptz;

COMMENT ON COLUMN store_products.list_price_at IS
  'When the list price was last changed in the panel; NULL when it never was. Prices the store showed before it are not compared with it.';

-- ─── store_purchases ──────────────────────────────────────────────────────
ALTER TABLE store_purchases
  ADD COLUMN IF NOT EXISTS shown_price_minor bigint,
  ADD COLUMN IF NOT EXISTS shown_currency    char(3);
ALTER TABLE store_purchases DROP CONSTRAINT IF EXISTS store_purchases_shown_price;
ALTER TABLE store_purchases ADD CONSTRAINT store_purchases_shown_price
  CHECK ((shown_price_minor IS NULL) = (shown_currency IS NULL) AND (shown_price_minor IS NULL OR shown_price_minor > 0));

COMMENT ON COLUMN store_purchases.shown_price_minor IS
  'The price the store showed in the app for one of the product at the purchase, in shown_currency''s ISO 4217 minor unit, as the app said it. A hint only: revenue reads store_events.';
COMMENT ON COLUMN store_purchases.shown_currency IS 'ISO 4217 code of shown_price_minor; NULL with it.';

CREATE INDEX IF NOT EXISTS store_purchases_paid_idx ON store_purchases (product_ref, expires_at) INCLUDE (user_id)
  WHERE kind = 1 AND state IN (2, 3, 4) AND user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS store_purchases_shown_idx ON store_purchases (product_ref, id)
  WHERE shown_price_minor IS NOT NULL;

-- ─── Grants ───────────────────────────────────────────────────────────────
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (replaced_by) ON plans TO app_ro;
    GRANT SELECT (list_price_at) ON store_products TO app_ro;
    GRANT SELECT (shown_price_minor, shown_currency) ON store_purchases TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
