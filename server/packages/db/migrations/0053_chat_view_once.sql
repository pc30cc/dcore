-- 0053 - View-once photos.
--
-- - app_config: chat.view_once_days (14; 1 to 30), how long a view-once
--   photo waits to be opened before it expires and its file is deleted.
-- - messages: the comment names the new flag bits. A view-once photo is a
--   kind 2 message with flag 16 (set by the send, with "vo":1 in its body);
--   the worker sets 32 once the recipient opened it and 64 when its file is
--   deleted (a day after the opening, or after it expired unopened). Each is
--   one rare UPDATE of the row; the column's range (0 to 255) holds them.
--
-- The runner wraps the file in one transaction. It adds one row and changes
-- no schema.

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('chat.view_once_days', '14')
ON CONFLICT (key) DO NOTHING;

-- ─── messages ─────────────────────────────────────────────────────────────
COMMENT ON TABLE messages IS
  'Write-behind (Valkey stream wb:msg); retention by dropping monthly partitions (partitioned_tables.retention). kind: 1 text (ref_id = replied message, optional), 2 image (ref_id = media id), 3 voice (ref_id = media id), 4 GIF (body = provider id), 5 call line (ref_id = calls.id, body = summary JSON), 6 like note (the like''s comment, first line after a match; ref_id = liked item), 7 reaction (ref_id = target message, body = emoji, empty = removed), 8 unsend (ref_id = target message). flags: 1 risky pattern (link, money, phone number), 2 hidden by moderation, 4 sent after an "are you sure?" warning, 8 body removed after an unsend, 16 view-once photo, 32 view-once photo opened, 64 view-once file deleted.';
