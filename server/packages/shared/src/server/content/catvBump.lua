-- A bump of the catalogue version (cfg:catv, part of every cached card's
-- key), at most one per gap. A bump asked for while the gate is held is
-- kept as pending; the fields-resync job applies it once the gate is gone.
-- A new value is never one handed out before, even after the key was lost:
-- max(now in ms, current + 1).
-- KEYS[1] cfg:catv, KEYS[2] the gate, KEYS[3] the pending marker
-- ARGV[1] now (ms), ARGV[2] gap (ms), ARGV[3] 'request' or 'apply'
-- Returns {bumped (0/1), ms until the gate opens, pending (0/1)}.
if ARGV[3] == 'apply' and redis.call('EXISTS', KEYS[3]) == 0 then
  return {0, 0, 0}
end
local wait = redis.call('PTTL', KEYS[2])
if wait > 0 then
  redis.call('SET', KEYS[3], '1')
  return {0, wait, 1}
end
local now = tonumber(ARGV[1])
local current = tonumber(redis.call('GET', KEYS[1]) or '0') or 0
local value = now
if current + 1 > value then value = current + 1 end
redis.call('SET', KEYS[1], string.format('%d', value))
redis.call('SET', KEYS[2], '1', 'PX', ARGV[2])
redis.call('DEL', KEYS[3])
return {1, 0, 0}
