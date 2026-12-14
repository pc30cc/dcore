-- A detector's firing check on a person, in one step: nothing while its
-- quiet period after a no-violation close holds, else at most once a day.
--
-- KEYS[1] sp:quiet:<detector>:<uid>  KEYS[2] sp:fired:<detector>:<uid>
-- ARGV[1] the day's mark lifetime (s)
--
-- Returns 1 when the detector may file now (the mark was set by this call),
-- else 0.

if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
if redis.call('SET', KEYS[2], '1', 'NX', 'EX', tonumber(ARGV[1])) then return 1 end
return 0
