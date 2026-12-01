-- A pool member's request token bucket (see rateLimit.ts, whose tokenBucketStep is the same rule).
-- KEYS[1] st:rl:<id> (hash: tokens, ts)
-- ARGV[1] now (ms)
-- ARGV[2] rate (tokens per second; the bucket holds one second of them)
-- Returns 0 when a token was taken, else the milliseconds to wait before trying again.
local key = KEYS[1]
local now = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local h = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(h[1] or '')
local ts = tonumber(h[2] or '')
if tokens == nil or ts == nil then
  tokens = rate
  ts = now
end
if now > ts then
  tokens = tokens + (now - ts) * rate / 1000
  if tokens > rate then tokens = rate end
  ts = now
end
local wait = 0
if tokens >= 1 then
  tokens = tokens - 1
else
  wait = math.ceil((1 - tokens) * 1000 / rate)
end
redis.call('HSET', key, 'tokens', string.format('%.6f', tokens), 'ts', string.format('%d', ts))
redis.call('PEXPIRE', key, 10000)
return wait
