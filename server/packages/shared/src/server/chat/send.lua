-- A chat message, in one step: the conversation must be active and the
-- sender one of its two people (its cached state `mt:<m>`, and no end
-- tombstone `mte:<m>`, so a send racing an unmatch or a block is either
-- before it or refused); a client id seen in the last 15 minutes answers
-- with the message it made then; otherwise the message is appended to the
-- write-behind stream with its pre-minted id, its record kept for retries,
-- and the conversation list state moved: the newest message (only by a
-- newer id), both lists' order, the recipient's unread count and both list
-- versions.
--
-- KEYS[1] mte:<m>   KEYS[2] mt:<m>    KEYS[3] idem:msg:<uid>:<clientId>
-- KEYS[4] wb:msg    KEYS[5] lm:<m>    KEYS[6] cl:<lo>   KEYS[7] cl:<hi>
-- KEYS[8] unr:<lo>  KEYS[9] unr:<hi>  KEYS[10] cv:<lo>  KEYS[11] cv:<hi>
-- KEYS[12] nudge:due  KEYS[13] sp:cp:<uid>:<hash>  KEYS[14] sp:el:<uid>
--
-- ARGV[1] message id, ARGV[2] match id, ARGV[3] sender id, ARGV[4] kind
-- code, ARGV[5] ref id or '', ARGV[6] flags, ARGV[7] body, ARGV[8] '1' when
-- there is a body, ARGV[9] the message's time (ms), ARGV[10] its preview,
-- ARGV[11] its effect on the lists ('news', 'reaction', 'unsend'),
-- ARGV[12] '1' when the other person receives it (else only the sender's
-- side moves), ARGV[13] the record a retry gets back, ARGV[14] the record's
-- lifetime (s), ARGV[15] lm: lifetime (s), ARGV[16] lists' lifetime (s),
-- ARGV[17] now (ms, for the versions), ARGV[18..20] lo, hi and state of a
-- state the caller checked the send against (read from PostgreSQL while the
-- copy was fenced, or a copy that expired since), used only while `mt:<m>`
-- holds none ('': none given). It is as safe as the copy: every end leaves
-- its tombstone before it drops the copy, and the tombstone is checked first.
-- ARGV[21] when the recipient's reminder is due (ms), or '' to leave
-- `nudge:due` alone (reminders off, or a kind that moves no turn): a sent
-- message arms `<m>:<recipient>:t` (only when the recipient receives it)
-- and takes the sender's `t` and `m` members, and the recipient's `m`.
-- ARGV[22] the member a sent text adds to KEYS[13] (the copied-messages
-- detector's HyperLogLog of conversations), or '' to leave it alone;
-- ARGV[23] its lifetime (s), set when it is made. ARGV[24] the member a
-- sent text adds to KEYS[14] (the early-links detector's HyperLogLog of the
-- people a sender wrote a link or a contact to, here the other person of a
-- new conversation), or '' to leave it alone; ARGV[25] its lifetime (s),
-- set when it is made. The detectors' counts run after the send's own
-- writes and never fail it: an error there is returned, not raised.
--
-- Returns {'sent', <stream id>, <side>, <copies>, <early>, <error>}
-- (<copies>, <early>: KEYS[13]'s and KEYS[14]'s counts when this send added
-- a member to them, else 0; <error>: a detector count's error, else ''),
-- {'replay', <record>}, {'ended'}, {'nostate'} (not cached and none given:
-- read it and try again) or {'notmember'}.

local function newer(a, b)
  if #a ~= #b then return #a > #b end
  return a > b
end

-- A detector's HyperLogLog: the member added, the window set by the first
-- one (right after the add, so a count that fails never leaves the key
-- without its expiry); the count when the member was new, else 0; and an
-- error, if any.
local function count(key, member, ttl)
  local added = redis.pcall('PFADD', key, member)
  if type(added) == 'table' and added.err then return 0, added.err end
  local expired = redis.pcall('EXPIRE', key, ttl, 'NX')
  if type(expired) == 'table' and expired.err then return 0, expired.err end
  if added ~= 1 then return 0, nil end
  local n = redis.pcall('PFCOUNT', key)
  if type(n) == 'table' and n.err then return 0, n.err end
  return n, nil
end

local function bump(key, now, ttl)
  local current = tonumber(redis.call('GET', key) or '')
  local nextValue = now
  if current and current >= now then nextValue = current + 1 end
  redis.call('SET', key, nextValue, 'EX', ttl)
end

if redis.call('EXISTS', KEYS[1]) == 1 then return {'ended'} end
local state = redis.call('HMGET', KEYS[2], 'lo', 'hi', 'st')
if not state[1] or not state[2] then
  if (ARGV[18] or '') == '' then return {'nostate'} end
  state = {ARGV[18], ARGV[19], ARGV[20]}
end
if state[3] ~= '1' then return {'ended'} end
local sender = ARGV[3]
local side
if state[1] == sender then side = 'lo' elseif state[2] == sender then side = 'hi' else return {'notmember'} end

local prior = redis.call('GET', KEYS[3])
if prior then return {'replay', prior} end

local fields = {'id', ARGV[1], 'm', ARGV[2], 's', sender, 'k', ARGV[4], 'r', ARGV[5], 'f', ARGV[6]}
if ARGV[8] == '1' then
  fields[#fields + 1] = 'b'
  fields[#fields + 1] = ARGV[7]
end
local streamId = redis.call('XADD', KEYS[4], '*', unpack(fields))
redis.call('SET', KEYS[3], ARGV[13], 'EX', tonumber(ARGV[14]))

local effect = ARGV[11]
local both = ARGV[12] == '1'
local now = tonumber(ARGV[17])
local listTtl = tonumber(ARGV[16])
local last = redis.call('HGET', KEYS[5], 'id')
local moves = false
if effect == 'news' then
  moves = (not last) or newer(ARGV[1], last)
elseif effect == 'unsend' then
  -- Taking back the newest message makes the unsend the preview.
  moves = last and last == ARGV[5]
end
if moves then
  redis.call('HSET', KEYS[5], 'id', ARGV[1], 's', sender, 'k', ARGV[4], 'r', ARGV[5], 'f', ARGV[6], 'p', ARGV[10])
  redis.call('EXPIRE', KEYS[5], tonumber(ARGV[15]))
end
if effect == 'news' or moves then
  for i = 6, 7 do
    local own = (i == 6 and side == 'lo') or (i == 7 and side == 'hi')
    if own or both then
      redis.call('ZADD', KEYS[i], 'GT', tonumber(ARGV[9]), ARGV[2])
      redis.call('EXPIRE', KEYS[i], listTtl)
    end
  end
end
if effect == 'news' and both then
  local unread = KEYS[9]
  if side == 'hi' then unread = KEYS[8] end
  redis.call('HINCRBY', unread, ARGV[2], 1)
  redis.call('EXPIRE', unread, listTtl)
  -- The newest message counted for the recipient (`u<side>` in lm:): a read up to it clears their count, whatever
  -- came after it (their own reply, an unsend, a call line of theirs).
  if redis.call('HEXISTS', KEYS[5], 'id') == 1 then
    local field = 'u' .. ((side == 'lo') and 'hi' or 'lo')
    local counted = redis.call('HGET', KEYS[5], field)
    if (not counted) or newer(ARGV[1], counted) then redis.call('HSET', KEYS[5], field, ARGV[1]) end
  end
end
if effect == 'news' or moves then
  if side == 'lo' or both then bump(KEYS[10], now, listTtl) end
  if side == 'hi' or both then bump(KEYS[11], now, listTtl) end
end
if (ARGV[21] or '') ~= '' then
  local recipient = state[1]
  if side == 'lo' then recipient = state[2] end
  local m = ARGV[2]
  if both then
    redis.call('ZADD', KEYS[12], tonumber(ARGV[21]), m .. ':' .. recipient .. ':t')
    redis.call('ZREM', KEYS[12], m .. ':' .. sender .. ':t', m .. ':' .. sender .. ':m', m .. ':' .. recipient .. ':m')
  else
    redis.call('ZREM', KEYS[12], m .. ':' .. sender .. ':t', m .. ':' .. sender .. ':m')
  end
end
local copies, early, failed = 0, 0, ''
if (ARGV[22] or '') ~= '' then
  local err
  copies, err = count(KEYS[13], ARGV[22], tonumber(ARGV[23]))
  if err then failed = err end
end
if (ARGV[24] or '') ~= '' then
  local err
  early, err = count(KEYS[14], ARGV[24], tonumber(ARGV[25]))
  if err then failed = err end
end
return {'sent', streamId, side, copies, early, failed}
