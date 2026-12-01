-- An app reports a campaign push it opened. Only a campaign that sent
-- (its counters exist) records it, so no key can be planted.
-- KEYS[1]: cmp:<id>:n, KEYS[2]: cmp:<id>:op. ARGV[1]: the opener, ARGV[2]: TTL (s).
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('PFADD', KEYS[2], ARGV[1])
if redis.call('TTL', KEYS[2]) < 0 then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[2])) end
return 1
