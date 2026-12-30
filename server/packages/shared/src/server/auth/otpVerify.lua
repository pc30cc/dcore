-- Checks a code against a challenge. KEYS[1] otp:n:<phoneHash>: the codes
-- of the number that are still good, KEYS[2] otp:ch:<challengeId>, KEYS[3]
-- the per-IP verify counter, KEYS[4] the wrong codes of the number today
-- (review challenges only: their code is fixed, so they get a daily cap of
-- their own). ARGV: purpose, IP cap, IP window (ms), wrong codes allowed, the
-- HMAC of the given code bound to this number and purpose, the HMAC of the
-- given code as a review-account code, the review number's daily cap of wrong
-- codes, its window (ms).
--
-- Any code the number was sent and that has not ended is right under any of
-- its challenges: a message that took longer than the wait for the next one
-- is still good when it comes, and so is one whose start got no answer.
--
-- Replies: {'ip_limited', ms} · {'missing'} (expired, used, or another
-- purpose) · {'locked'} (the last allowed wrong code, a review number at its
-- daily cap, or already dead: the challenge is gone) · {'wrong', attempts
-- left} · {'ok', sealed number, review flag, integrity tier code or nil}
-- (the challenge and every code of the number are gone: a code works once).
local tries = redis.call('INCR', KEYS[3])
if tries == 1 then redis.call('PEXPIRE', KEYS[3], ARGV[3]) end
if tries > tonumber(ARGV[2]) then
  return {'ip_limited', redis.call('PTTL', KEYS[3])}
end
local fields = redis.call('HMGET', KEYS[2], 'k', 'r', 's', 'i', 'n', 'h')
local k, r, s, i, n, h = fields[1], fields[2], fields[3], fields[4], fields[5], fields[6]
if not k or k ~= ARGV[1] then
  return {'missing'}
end
local review = r == '1'
local reviewCap = tonumber(ARGV[7])
if review and (tonumber(redis.call('GET', KEYS[4]) or '0') or 0) >= reviewCap then
  redis.call('DEL', KEYS[2])
  return {'locked'}
end
-- Every code of the number was used or has ended: there is nothing to be right.
if not review and redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('DEL', KEYS[2])
  return {'missing'}
end
local allowed = tonumber(ARGV[4])
local used = tonumber(n) or 0
if used >= allowed then
  redis.call('DEL', KEYS[2])
  return {'locked'}
end
local right = false
if review then
  right = h == ARGV[6]
else
  local ends = redis.call('HGET', KEYS[1], ARGV[5])
  if ends then
    local t = redis.call('TIME')
    right = tonumber(ends) > tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
  end
end
if right then
  redis.call('DEL', KEYS[1], KEYS[2])
  return {'ok', s, r, i}
end
used = redis.call('HINCRBY', KEYS[2], 'n', 1)
if review then
  local wrong = redis.call('INCR', KEYS[4])
  if wrong == 1 then redis.call('PEXPIRE', KEYS[4], ARGV[8]) end
  if wrong >= reviewCap then
    redis.call('DEL', KEYS[2])
    return {'locked'}
  end
end
if used >= allowed then
  redis.call('DEL', KEYS[2])
  return {'locked'}
end
return {'wrong', allowed - used}
