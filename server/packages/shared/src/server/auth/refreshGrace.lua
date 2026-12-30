-- The refresh grace of one session (KEYS[1] rtg:<sid>, a hash): field =
-- hash of the refresh token that was used, value = "<deadline ms>|p" while
-- a refresh with it is in flight, "<deadline ms>|<sealed answer>" once it
-- answered. Each entry keeps its own deadline; the key lives as long as the
-- last one, and entries past theirs go with the next write. KEYS[2]: the
-- session's refresh counter (claim only).
--
-- claim:    ARGV: 'claim', token hash, in-flight ms, count (1/0), cap, window ms
--           → {'limited', ms} · {'done', answer} · {'pending'} · {'claimed'}
-- complete: ARGV: 'complete', token hash, keep ms, sealed answer → {'ok'}
-- used:     ARGV: 'used', grace ms, keep ms, token's issue time ms, tolerance ms
--           → {'ok'} (the answers given up to that time live only the grace longer)
-- release:  ARGV: 'release', token hash → {'ok'} (drops an in-flight entry only)
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local mode = ARGV[1]

local function parts(v)
  local sep = v and string.find(v, '|', 1, true)
  if not sep then return 0, nil end
  return tonumber(string.sub(v, 1, sep - 1)) or 0, string.sub(v, sep + 1)
end

local function read(field)
  local deadline, body = parts(redis.call('HGET', KEYS[1], field))
  if deadline <= now then return nil end
  return body
end

-- Drops the entries past their deadline and lets the key live as long as the last one.
local function settle()
  local all = redis.call('HGETALL', KEYS[1])
  local last = 0
  for i = 1, #all, 2 do
    local deadline = parts(all[i + 1])
    if deadline <= now then redis.call('HDEL', KEYS[1], all[i]) elseif deadline > last then last = deadline end
  end
  if last > now then redis.call('PEXPIRE', KEYS[1], last - now) end
end

if mode == 'claim' then
  if ARGV[4] == '1' then
    local n = redis.call('INCR', KEYS[2])
    if n == 1 then redis.call('PEXPIRE', KEYS[2], ARGV[6]) end
    if n > tonumber(ARGV[5]) then return {'limited', redis.call('PTTL', KEYS[2])} end
  end
  local body = read(ARGV[2])
  if body == 'p' then return {'pending'} end
  if body then return {'done', body} end
  redis.call('HSET', KEYS[1], ARGV[2], (now + tonumber(ARGV[3])) .. '|p')
  settle()
  return {'claimed'}
elseif mode == 'complete' then
  redis.call('HSET', KEYS[1], ARGV[2], (now + tonumber(ARGV[3])) .. '|' .. ARGV[4])
  settle()
  return {'ok'}
elseif mode == 'used' then
  local soon = now + tonumber(ARGV[2])
  local all = redis.call('HGETALL', KEYS[1])
  for i = 1, #all, 2 do
    local deadline, body = parts(all[i + 1])
    local answered = deadline - tonumber(ARGV[3])
    if body and body ~= 'p' and deadline > soon and answered <= tonumber(ARGV[4]) + tonumber(ARGV[5]) then
      redis.call('HSET', KEYS[1], all[i], soon .. '|' .. body)
    end
  end
  settle()
  return {'ok'}
elseif mode == 'release' then
  local _, body = parts(redis.call('HGET', KEYS[1], ARGV[2]))
  if body == 'p' then redis.call('HDEL', KEYS[1], ARGV[2]) end
  return {'ok'}
end
return redis.error_reply('unknown mode')
