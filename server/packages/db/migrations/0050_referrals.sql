-- 0050 - Invites: a person's code, the claims made with it and the rewards.
--
-- - referral_codes: one code per account, 8 characters of Crockford base32
--   without 0 1 I L O U, made the first time the account reads its invite.
--   Rows are never deleted (an erased account keeps its tombstone row), so a
--   code is never handed to anyone else.
-- - referrals: who claimed whose code, once per invited account ever. A
--   claim waits (pending) until the invited account qualifies, then the
--   worker rewards it or refuses it in one transaction; one that waits past
--   the settings' days expires. A claim of one's own code is refused by the
--   API and never stored.
-- - referrals_inviter_idx serves an account's counts and the reward cap;
--   referrals_pending_idx the daily sweep.
-- - wallet_ledger: a reward (reason 5) is credited once per invited account
--   and person (ref_id = the invited account's id).
-- - app_config: referral.settings (off).
--
-- The runner wraps the file in one transaction. Both tables are new and
-- empty; wallet_ledger holds no reason-5 row before this file.

-- ─── referral_codes ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS referral_codes (
  user_id     bigint      PRIMARY KEY REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  code        text        NOT NULL UNIQUE CHECK (code ~ '^[2-9A-HJKMNP-TV-Z]{8}$')
);

COMMENT ON TABLE referral_codes IS
  'One invite code per account (8 characters of Crockford base32 without 0 1 I L O U), made on the account''s first read of its invite and never reused. Shown to the panel on the person''s own page only.';

-- ─── referrals ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id     bigint      PRIMARY KEY REFERENCES users (id),
  inviter_id     bigint      NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  status         smallint    NOT NULL DEFAULT 1 CHECK (status BETWEEN 1 AND 4),
  refuse_reason  smallint    CHECK (refuse_reason BETWEEN 1 AND 5),
  CONSTRAINT referrals_not_self CHECK (inviter_id <> invitee_id),
  CONSTRAINT referrals_refused CHECK ((status = 3) = (refuse_reason IS NOT NULL)),
  CONSTRAINT referrals_decided CHECK ((status = 1) = (decided_at IS NULL))
);

CREATE INDEX IF NOT EXISTS referrals_inviter_idx ON referrals (inviter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS referrals_pending_idx ON referrals (created_at) WHERE status = 1;

COMMENT ON TABLE referrals IS
  'An invited account (invitee_id, invited once ever) and whose code it claimed. status: 1 pending, 2 rewarded, 3 refused, 4 expired. refuse_reason: 1 self, 2 same device (a device the inviter used in the last 90 days), 3 inviter not active, 4 cap reached (the invited person still gets theirs), 5 invitee left. Both rewards are wallet_ledger reason 5 rows (store 0, ref_id = invitee_id) written in the transaction that decides the claim.';

-- ─── wallet_ledger ────────────────────────────────────────────────────────
-- A reward is credited once to each of the two people, whatever retries happen.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_referral_once_idx ON wallet_ledger (reason, ref_id, user_id) WHERE reason = 5;

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('referral.settings', '{"enabled": false, "qualify": "approved", "inviter_reward": {"item": "boost", "quantity": 1}, "invitee_reward": {"item": "boost", "quantity": 1}, "cap_per_30_days": 10, "claim_days": 7, "pending_days": 30}')
ON CONFLICT (key) DO NOTHING;

-- ─── Grants ───────────────────────────────────────────────────────────────
-- app_rw has the DML on the new tables through 0009's default privileges.
-- The analytics role reads the claims, never a code.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    GRANT SELECT (user_id, created_at) ON referral_codes TO app_ro;
    GRANT SELECT (invitee_id, inviter_id, created_at, decided_at, status, refuse_reason) ON referrals TO app_ro;
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped (development database?)';
  END IF;
END
$grants$;
