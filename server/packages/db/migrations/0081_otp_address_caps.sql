-- 0081 — The sign-in codes' limits by address become a wide net. Phones on
-- mobile data and behind a VPN share one public address by the hundred, so
-- ten codes and thirty tries an hour locked out people who had done nothing.
-- The number and the phone keep their own daily limits, and an address gets
-- its counts back when a code is entered right (apps/api/src/auth/otp.ts).
-- Caps the panel already changed are kept.

UPDATE app_config
   SET value = value || '{"ip_hourly": 60, "verify_ip_hourly": 200}'::jsonb, updated_at = now()
 WHERE key = 'auth.otp_caps'
   AND value @> '{"ip_hourly": 10, "verify_ip_hourly": 30}'::jsonb;
