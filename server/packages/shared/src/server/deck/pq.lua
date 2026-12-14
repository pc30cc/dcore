-- The decision counters of one swipe batch's decisions (accepted swipes on
-- people the batch took out of the swiper's deck queue), sent in the batch's
-- counter MULTI (no round trip of its own).
-- KEYS[1]: the shadowbanned ids (`sb:ids`), KEYS[2]: everyone's counters
-- (`pq:all`), KEYS[3]: the ids to read again (`pq:dirty`), KEYS[4]: the
-- swiper's counters, KEYS[5..]: each target's counters.
-- ARGV[1]: the swiper's id, ARGV[2]: the like week, ARGV[3]: the counters'
-- lifetime in seconds, then for each target, in the order of KEYS[5..], its
-- id and 1 for a like or a super like, 0 for a pass.
-- Fields per week `w`: `w:r` decisions received, `w:l` likes received,
-- `w:m` decisions made, `w:g` likes made.
-- Returns the decisions counted: 0 (nothing is written) when the swiper is
-- in `sb:ids`, when `sb:ids` does not exist (once built it always holds the
-- member 0, so a missing set is one not built yet or lost: nobody can be
-- told apart from a shadowbanned swiper until the next rebuild), or when the
-- batch has no target.
local n = #KEYS - 4
if n <= 0 then return 0 end
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then return 0 end
local w = ARGV[2]
local ttl = tonumber(ARGV[3])
local likes = 0
local dirty = { ARGV[1] }
for i = 1, n do
  local key = KEYS[4 + i]
  redis.call('HINCRBY', key, w .. ':r', 1)
  if ARGV[3 + 2 * i] == '1' then
    redis.call('HINCRBY', key, w .. ':l', 1)
    likes = likes + 1
  end
  redis.call('EXPIRE', key, ttl)
  dirty[#dirty + 1] = ARGV[2 + 2 * i]
end
redis.call('HINCRBY', KEYS[4], w .. ':m', n)
if likes > 0 then redis.call('HINCRBY', KEYS[4], w .. ':g', likes) end
redis.call('EXPIRE', KEYS[4], ttl)
redis.call('HINCRBY', KEYS[2], w .. ':r', n)
redis.call('HINCRBY', KEYS[2], w .. ':m', n)
if likes > 0 then
  redis.call('HINCRBY', KEYS[2], w .. ':l', likes)
  redis.call('HINCRBY', KEYS[2], w .. ':g', likes)
end
redis.call('EXPIRE', KEYS[2], ttl)
redis.call('SADD', KEYS[3], unpack(dirty))
return n
