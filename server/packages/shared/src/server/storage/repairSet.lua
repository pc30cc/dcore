-- Adds photo versions to a member's repair set, never past its cap (see repairSet.ts).
-- KEYS[1] st:dirty:<id> (set), KEYS[2] st:dirtyover:<id> (flag)
-- ARGV[1] cap, ARGV[2..] entries "<photoId>.<ver>"
-- Returns { added, overflowSetNow }: overflowSetNow is 1 for the one call that set the flag (it owes the full walk).
local cap = tonumber(ARGV[1])
local added = 0
local over = 0
for i = 2, #ARGV do
  if redis.call('SISMEMBER', KEYS[1], ARGV[i]) == 0 then
    if redis.call('SCARD', KEYS[1]) >= cap then
      over = 1
    else
      redis.call('SADD', KEYS[1], ARGV[i])
      added = added + 1
    end
  end
end
local setNow = 0
if over == 1 then
  if redis.call('SET', KEYS[2], '1', 'NX') then setNow = 1 end
end
return { added, setNow }
