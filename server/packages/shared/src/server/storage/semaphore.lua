-- A pool member's permits across every process (see semaphore.ts).
-- KEYS[1] st:sem:<id> (sorted set: holder -> expiry ms)
-- ARGV[1] op: acquire | renew | release | count
-- ARGV[2] holder
-- ARGV[3] now (ms)
-- ARGV[4] permits
-- ARGV[5] holder lifetime (ms)
local key = KEYS[1]
local op = ARGV[1]
local holder = ARGV[2]
local now = tonumber(ARGV[3])
local permits = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])

redis.call('ZREMRANGEBYSCORE', key, '-inf', string.format('%d', now))

if op == 'acquire' then
  if redis.call('ZSCORE', key, holder) then
    redis.call('ZADD', key, string.format('%d', now + ttl), holder)
    redis.call('PEXPIRE', key, ttl)
    return 1
  end
  if redis.call('ZCARD', key) < permits then
    redis.call('ZADD', key, string.format('%d', now + ttl), holder)
    redis.call('PEXPIRE', key, ttl)
    return 1
  end
  return 0
elseif op == 'renew' then
  if redis.call('ZSCORE', key, holder) then
    redis.call('ZADD', key, 'XX', string.format('%d', now + ttl), holder)
    redis.call('PEXPIRE', key, ttl)
    return 1
  end
  return 0
elseif op == 'release' then
  return redis.call('ZREM', key, holder)
end
return redis.call('ZCARD', key)
