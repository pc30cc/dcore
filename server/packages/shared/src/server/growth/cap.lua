-- The per-person daily cap of campaign pushes: one counter per person and
-- local day (KEYS). ARGV[1]: the cap, ARGV[2]: the counters' TTL (s).
-- Returns 1 for a person still under the cap (counted), 0 otherwise.
local out = {}
for i = 1, #KEYS do
  local n = redis.call('INCR', KEYS[i])
  if n == 1 then redis.call('EXPIRE', KEYS[i], tonumber(ARGV[2])) end
  if n > tonumber(ARGV[1]) then
    redis.call('DECR', KEYS[i])
    out[i] = 0
  else
    out[i] = 1
  end
end
return out
