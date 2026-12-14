-- An admin export's record (KEYS[2], exp:a:r:<uid>:<contents>), written only
-- while the request of its contents (KEYS[1], exp:a:<uid>:<contents>) names
-- the export, in one step: a record never outlives a request removed
-- meanwhile (removing a person's exports deletes both keys), and never
-- replaces the record of a later request.
-- ARGV[1] the export's id, ARGV[2] the record, ARGV[3] its life in seconds.
-- Returns 1 written, 0 the request names another export (or is unreadable),
-- -1 there is no request.
local requested = redis.call('GET', KEYS[1])
if not requested then
  return -1
end
local ok, request = pcall(cjson.decode, requested)
if not ok or type(request) ~= 'table' or request['id'] ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1
