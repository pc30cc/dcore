-- Takes up to ARGV[2] recipients due by ARGV[1] (ms) off a campaign queue,
-- so two senders never take the same person. KEYS[1]: cmp:<id>:q.
-- Returns uid, score, uid, score, ...
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'WITHSCORES', 'LIMIT', 0, tonumber(ARGV[2]))
for i = 1, #due, 2 do
  redis.call('ZREM', KEYS[1], due[i])
end
return due
