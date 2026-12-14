-- Compare-and-swap of one string key.
-- KEYS[1] the key
-- ARGV[1] '1' when the key is expected to hold ARGV[2], '0' when it is expected to be absent
-- ARGV[2] the expected value
-- ARGV[3] '1' to write ARGV[4], '0' to delete the key
-- ARGV[4] the new value
-- ARGV[5] its time to live in milliseconds (a positive integer)
-- Returns 1 when the key held what was expected (and was changed), else 0.
local current = redis.call('GET', KEYS[1])
if ARGV[1] == '1' then
  if current ~= ARGV[2] then return 0 end
elseif current then
  return 0
end
if ARGV[3] == '1' then
  redis.call('SET', KEYS[1], ARGV[4], 'PX', tonumber(ARGV[5]))
else
  redis.call('DEL', KEYS[1])
end
return 1
