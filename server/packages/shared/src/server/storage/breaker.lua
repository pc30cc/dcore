-- A pool member's circuit breaker (see breaker.ts, whose breakerStep is the same table).
-- KEYS[1] st:cb:<id> (hash)
-- ARGV[1] op: report | probe | probe_result | close | read
-- ARGV[2] now (ms)
-- ARGV[3] report: outcome; probe_result: '1' ok or '0' failed
-- ARGV[4] code ('' for none)
local key = KEYS[1]
local op = ARGV[1]
local now = tonumber(ARGV[2])
local h = redis.call('HMGET', key, 'state', 'fails', 'raFails', 'raFirstAt', 'openedAt', 'probeAt', 'probes', 'code')
local state = h[1] or 'closed'
local fails = tonumber(h[2] or '0')
local raFails = tonumber(h[3] or '0')
local raFirstAt = tonumber(h[4] or '0')
local openedAt = tonumber(h[5] or '0')
local probeAt = tonumber(h[6] or '0')
local probes = tonumber(h[7] or '0')
local code = h[8] or ''

local FAILS_TO_OPEN = 5
local RA_TO_OPEN = 20
local RA_MIN_SPAN = 600000
local PROBE_FIRST = 300000
local PROBE_MAX = 1800000

local function open(why)
  state = 'open'
  openedAt = now
  probeAt = now + PROBE_FIRST
  probes = 0
  fails = 0
  raFails = 0
  raFirstAt = 0
  code = why
end

local function close()
  state = 'closed'
  fails = 0
  raFails = 0
  raFirstAt = 0
  openedAt = 0
  probeAt = 0
  probes = 0
  code = ''
end

local allowed = 0
if op == 'report' and state == 'closed' then
  local outcome = ARGV[3]
  local given = ARGV[4]
  if outcome == 'ok' then
    fails = 0
    raFails = 0
    raFirstAt = 0
  elseif outcome == 'connection' then
    fails = fails + 1
    if fails >= FAILS_TO_OPEN then
      if given == '' then given = 'connection' end
      open(given)
    end
  elseif outcome == 'auth' or outcome == 'bucket_missing' or outcome == 'mark_missing' then
    open(outcome)
  elseif outcome == 'rate_or_auth' then
    raFails = raFails + 1
    if raFirstAt == 0 then raFirstAt = now end
    if raFails >= RA_TO_OPEN and now - raFirstAt >= RA_MIN_SPAN then open('rate_or_auth') end
  end
elseif op == 'probe' then
  if state == 'open' and now >= probeAt then
    probes = probes + 1
    local wait = PROBE_FIRST * (2 ^ probes)
    if wait > PROBE_MAX then wait = PROBE_MAX end
    probeAt = now + wait
    allowed = 1
  end
elseif op == 'probe_result' then
  if state == 'open' and ARGV[3] == '1' then close() end
elseif op == 'close' then
  close()
end

if op ~= 'read' then
  redis.call('HSET', key,
    'state', state,
    'fails', string.format('%d', fails),
    'raFails', string.format('%d', raFails),
    'raFirstAt', string.format('%d', raFirstAt),
    'openedAt', string.format('%d', openedAt),
    'probeAt', string.format('%d', probeAt),
    'probes', string.format('%d', probes),
    'code', code)
end
return { state, fails, raFails, raFirstAt, openedAt, probeAt, probes, code, allowed }
