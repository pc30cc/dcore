-- The deployment's announcement of a new config version on the shared
-- realtime channel: at most one per floor, each version at most once.
-- KEYS[1] cfg:v (the config version), KEYS[2] cfg:bv (the last version
-- announced; only raised), KEYS[3] cfg:bc (the floor lock, holding the
-- claim's token)
-- ARGV[1] 'claim', 'done' or 'release'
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

if mode == 'claim' then
  local version = number(KEYS[1])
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
