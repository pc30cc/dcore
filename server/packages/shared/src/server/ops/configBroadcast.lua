-- The deployment's announcement of a new config version on the shared
-- realtime channel: at most one per floor, each version at most once, and
-- none for a version that says nothing new to the phones.
-- KEYS[1] cfg:v (the config version), KEYS[2] cfg:bv (the last version
-- announced; only raised), KEYS[3] cfg:bc (the floor lock, holding the
-- claim's token), KEYS[4] cfg:pub (hash: `s` the newest version an API
-- process loaded, `h` what the phones read in it, hashed, `v` the version
-- that last changed that)
-- ARGV[1] 'seen', 'news', 'claim', 'done' or 'release'
-- seen:    ARGV[2] the version loaded, ARGV[3] the hash of what the phones
--          read in it. Returns {1, version, 0} when it is new to them, else
--          {0, the version that was, 0}.
-- news:    Returns {the newest version with news, cfg:bv, 0}.
-- claim:   ARGV[2] the floor (ms), ARGV[3] the claim's token.
--          Returns {1, version, 0} claimed (announce `version`), {0, version, 0}
--          nothing newer than cfg:bv, {-1, version, wait ms} the floor holds.
-- done:    ARGV[2] the version announced. Raises cfg:bv to it when higher;
--          the lock stays until its floor ends.
--          Returns {raised (0/1), cfg:bv after, 0}.
-- release: ARGV[3] the claim's token. A claim that announced nothing gives
--          the floor back (only its own lock). Returns {released (0/1), 0, 0}.
local mode = ARGV[1]
local function number(key)
  return tonumber(redis.call('GET', key) or '0') or 0
end
local function part(field)
  return tonumber(redis.call('HGET', KEYS[4], field) or '-1') or -1
end
-- The newest version that says something new to the phones. A version no API
-- process has loaded yet (none runs, or an older one) counts as news.
local function news()
  local version = number(KEYS[1])
  if part('s') >= version then
    return math.min(version, math.max(0, part('v')))
  end
  return version
end

if mode == 'seen' then
  local version = tonumber(ARGV[2]) or 0
  if version <= part('s') then
    return {0, part('v'), 0}
  end
  redis.call('HSET', KEYS[4], 's', string.format('%d', version))
  if redis.call('HGET', KEYS[4], 'h') == ARGV[3] then
    return {0, part('v'), 0}
  end
  redis.call('HSET', KEYS[4], 'h', ARGV[3], 'v', string.format('%d', version))
  return {1, version, 0}
end

if mode == 'news' then
  return {news(), number(KEYS[2]), 0}
end

if mode == 'claim' then
  local version = news()
  if version <= number(KEYS[2]) then
    return {0, version, 0}
  end
  local wait = redis.call('PTTL', KEYS[3])
  if wait > 0 then
    return {-1, version, wait}
  end
  redis.call('SET', KEYS[3], ARGV[3], 'PX', ARGV[2])
  return {1, version, 0}
end

if mode == 'done' then
  local announced = tonumber(ARGV[2]) or 0
  local last = number(KEYS[2])
  if announced > last then
    redis.call('SET', KEYS[2], string.format('%d', announced))
    return {1, announced, 0}
  end
  return {0, last, 0}
end

if mode == 'release' then
  if redis.call('GET', KEYS[3]) == ARGV[3] then
    redis.call('DEL', KEYS[3])
    return {1, 0, 0}
  end
  return {0, 0, 0}
end

return redis.error_reply('unknown mode')
