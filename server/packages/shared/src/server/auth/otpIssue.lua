-- Starts an OTP challenge. KEYS[1] otp:n:<phoneHash>: the codes sent to the
-- number that are still good (field: the code's HMAC, value: when it ends,
-- ms); this one joins the earlier ones, it does not replace them. KEYS[2]
-- otp:ch:<challengeId>: what the challenge is for. ARGV: the code's HMAC
-- (never the code), sealed number, purpose, review flag, lifetime (ms),
-- phone hash, the integrity tier code of a sign-in ('' for none).
--
-- A review account's HMAC stays on its challenge: nothing is sent to it.
local life = tonumber(ARGV[5])
local review = ARGV[4] == '1'
redis.call('HSET', KEYS[2], 'p', ARGV[6], 's', ARGV[2], 'k', ARGV[3], 'r', ARGV[4], 'n', 0)
if review then redis.call('HSET', KEYS[2], 'h', ARGV[1]) end
if ARGV[7] ~= nil and ARGV[7] ~= '' then redis.call('HSET', KEYS[2], 'i', ARGV[7]) end
redis.call('PEXPIRE', KEYS[2], life)
if not review then
  local t = redis.call('TIME')
  local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
  local codes = redis.call('HGETALL', KEYS[1])
  local last = now + life
  for i = 1, #codes, 2 do
    local ends = tonumber(codes[i + 1]) or 0
    if ends <= now then redis.call('HDEL', KEYS[1], codes[i]) elseif ends > last then last = ends end
  end
  redis.call('HSET', KEYS[1], ARGV[1], string.format('%.0f', now + life))
  redis.call('PEXPIREAT', KEYS[1], string.format('%.0f', last))
end
return 1
