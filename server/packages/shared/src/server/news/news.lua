-- What waits for one phone that asks for its pushes itself: a short list,
-- kept the way its notification drawer keeps them (a newer push with the
-- same tag takes the older one's place), until the phone has taken them.
--
-- KEYS[1] news:<device id>, a hash, <slot> -> one entry:
--   '<number> <id> <sent ms> <expires ms> <handed out 0|1> <data>'
--   It ends with the last of its entries: nothing said to somebody is kept
--   past its time.
-- KEYS[2] news:ask:<device id>, a hash: the phone asks for this list.
--   s  the number of the newest entry; they count up, so they are the order
--      in which the phone is told
--   w  how the phone asked for its news when that entry came (devices.news)
--   l  '<number> <id>' of the last entry handed out
--   Made when the phone registers or asks, and kept for a while after each
--   of the two; a push never makes it or keeps it. So a phone that is gone
--   is written to no more.
--
-- ARGV[1] says what to do:
--
-- 'open' <life s>
--   The phone registered: 1.
-- 'put' <now ms> <max> <slot> <id> <expires ms> <way> <data>
--   A push: 'put'; 'same' when it is there already; 'older' when the slot
--   holds a newer one; 'gone' when no phone asks for this list. What is past
--   its time goes, then the oldest over <max>.
-- 'stop' <now ms> <max> <slot> <id> <expires ms> <way> <data>
--   What is in the slot is over (a call stopped ringing): 'removed' when the
--   phone never got it, or when <data> is '' (nothing needs stopping there);
--   otherwise the stop takes its place as 'put' does, for a phone that did.
-- 'take' <now ms> <after> <life s>
--   The phone asks: lets go of what it was handed up to and with <after>
--   ('': nothing), and of what is past its time; answers {<way>, <entry>,
--   ...}, oldest first.
-- 'give' <how many> <number>... <number>...
--   What it is told: the first <how many> numbers are handed out, the others
--   are dropped; answers {<number>, <1 the first time>, ...} for those that
--   were still there (one that was stopped since 'take' is not).

local list, ask = KEYS[1], KEYS[2]

local function newer(a, b)
  if #a ~= #b then return #a > #b end
  return a > b
end

local function parse(slot, value)
  local number, id, expires, given = string.match(value, '^(%d+) (%d+) %d+ (%d+) ([01]) ')
  return { slot = slot, value = value, number = number, id = id, expires = tonumber(expires), given = given == '1' }
end

local function entries()
  local all = redis.call('HGETALL', list)
  local out = {}
  for i = 1, #all, 2 do out[#out + 1] = parse(all[i], all[i + 1]) end
  table.sort(out, function(a, b) return tonumber(a.number) < tonumber(b.number) end)
  return out
end

local function put(now, max, slot, id, expires, way, data)
  local current = redis.call('HGET', list, slot)
  if current then
    local e = parse(slot, current)
    if e.id == id then return 'same' end
    if newer(e.id, id) then return 'older' end
  end
  local number = redis.call('HINCRBY', ask, 's', 1)
  redis.call('HSET', ask, 'w', way)
  redis.call('HSET', list, slot, number .. ' ' .. id .. ' ' .. now .. ' ' .. expires .. ' 0 ' .. data)
  local left = tonumber(expires) - tonumber(now)
  if left > redis.call('PTTL', list) then redis.call('PEXPIRE', list, math.max(1, left)) end
  local kept = {}
  for _, e in ipairs(entries()) do
    if e.expires <= tonumber(now) then redis.call('HDEL', list, e.slot) else kept[#kept + 1] = e end
  end
  for i = 1, #kept - tonumber(max) do redis.call('HDEL', list, kept[i].slot) end
  return 'put'
end

-- The phone is there: what waits for it, and the numbers go on from there.
local function here(life)
  local waiting = entries()
  redis.call('HSETNX', ask, 's', #waiting > 0 and waiting[#waiting].number or 0)
  redis.call('EXPIRE', ask, life)
  return waiting
end

local op = ARGV[1]

if op == 'open' then
  here(ARGV[2])
  return 1
end

if op == 'take' then
  local now, after = tonumber(ARGV[2]), ARGV[3]
  local waiting = here(ARGV[4])
  local upTo = 0
  if after ~= '' then
    local number, id = string.match(redis.call('HGET', ask, 'l') or '', '^(%d+) (%d+)$')
    if id == after then upTo = tonumber(number) end
    for _, e in ipairs(waiting) do
      if e.id == after then upTo = math.max(upTo, tonumber(e.number)) end
    end
  end
  local out = { redis.call('HGET', ask, 'w') or '' }
  for _, e in ipairs(waiting) do
    if e.expires <= now or (e.given and tonumber(e.number) <= upTo) then
      redis.call('HDEL', list, e.slot)
    else
      out[#out + 1] = e.value
    end
  end
  return out
end

if op == 'give' then
  local many = tonumber(ARGV[2])
  local give, drop = {}, {}
  for i = 3, #ARGV do
    if i <= 2 + many then give[ARGV[i]] = true else drop[ARGV[i]] = true end
  end
  local out, last = {}, nil
  for _, e in ipairs(entries()) do
    if drop[e.number] then
      redis.call('HDEL', list, e.slot)
    elseif give[e.number] then
      if not e.given then
        redis.call('HSET', list, e.slot, (string.gsub(e.value, '^(%d+ %d+ %d+ %d+) 0 ', '%1 1 ')))
      end
      out[#out + 1] = e.number
      out[#out + 1] = e.given and '0' or '1'
      last = e.number .. ' ' .. e.id
    end
  end
  if last then redis.call('HSET', ask, 'l', last) end
  return out
end

-- 'put' and 'stop': only for a phone that registered or asked not long ago.
if redis.call('EXISTS', ask) == 0 then return 'gone' end
local now, max, slot, id, expires, way, data = ARGV[2], ARGV[3], ARGV[4], ARGV[5], ARGV[6], ARGV[7], ARGV[8]

if op == 'put' then return put(now, max, slot, id, expires, way, data) end

if op == 'stop' then
  local current = redis.call('HGET', list, slot)
  local e = current and parse(slot, current)
  if e and e.id == id then return 'same' end
  if (e and not e.given) or data == '' then
    redis.call('HDEL', list, slot)
    return 'removed'
  end
  return put(now, max, slot, id, expires, way, data)
end

return redis.error_reply('news: no such step')
