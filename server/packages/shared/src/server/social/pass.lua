-- Passes on people who may have liked the passer, atomically: each one
-- leaves the passer's pending likers; one who was there is kept for Second
-- Look, one who was not (a pass from the Second Look list, or on someone
-- never a liker) leaves Second Look too: a second no is final.
--
-- A quick pass (flag '1') on someone who was neither a pending liker nor in
-- Second Look is kept among the passer's quick passes; every other pass
-- removes the person from them.
--
-- KEYS[1..5]   lkin:<me>:<w-4..w>     who liked the passer, by week
-- KEYS[6..10]  lkin:<me>:<w-4..w>:s   super likers of the passer, by week
-- KEYS[11]     lk2:<me>               Second Look (member liker, score the pass in ms)
-- KEYS[12]     qp:<me>                quick passes (member the person, score the pass in ms)
--
-- ARGV[1] now in ms, ARGV[2] how long Second Look keeps a liker in seconds,
-- ARGV[3] how many it keeps at most (the newest), ARGV[4] how long the quick
-- passes keep a person in seconds, ARGV[5] how many they keep at most (the
-- newest), then pairs from ARGV[6]: a person passed and '1' for a quick pass
-- ('0' otherwise).
--
-- Returns how many were kept for Second Look.

local now = tonumber(ARGV[1])
local keep_s = tonumber(ARGV[2])
local cap = tonumber(ARGV[3])
local quick_keep_s = tonumber(ARGV[4])
local quick_cap = tonumber(ARGV[5])
local kept = 0
local quick = 0

for a = 6, #ARGV - 1, 2 do
  local id = ARGV[a]
  local removed = 0
  for i = 1, 10 do
    removed = removed + redis.call('SREM', KEYS[i], id)
  end
  if removed > 0 then
    redis.call('ZADD', KEYS[11], now, id)
    redis.call('ZREM', KEYS[12], id)
    kept = kept + 1
  else
    local second = redis.call('ZREM', KEYS[11], id)
    if ARGV[a + 1] == '1' and second == 0 then
      redis.call('ZADD', KEYS[12], now, id)
      quick = quick + 1
    else
      redis.call('ZREM', KEYS[12], id)
    end
  end
end

if kept > 0 then
  redis.call('ZREMRANGEBYSCORE', KEYS[11], '-inf', string.format('(%d', now - keep_s * 1000))
  redis.call('ZREMRANGEBYRANK', KEYS[11], 0, -(cap + 1))
  redis.call('EXPIRE', KEYS[11], keep_s)
end
if quick > 0 then
  redis.call('ZREMRANGEBYSCORE', KEYS[12], '-inf', string.format('(%d', now - quick_keep_s * 1000))
  redis.call('ZREMRANGEBYRANK', KEYS[12], 0, -(quick_cap + 1))
  redis.call('EXPIRE', KEYS[12], quick_keep_s)
end
return kept
