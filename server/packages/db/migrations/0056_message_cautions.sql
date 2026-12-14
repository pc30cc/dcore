-- 0056 - Message flag 128.
--
-- - messages: the comment names the new flag bit. A text message whose
--   banned term of severity 2 was let through carries 128 with 1 (set by
--   the send); a severity-1 term the sender confirmed keeps 4 with 1. The
--   API reads 4, 128 and 1 (with the body) to give a text message its
--   `caution` on the wire; nothing about it is stored. The column's range
--   (0 to 255) already holds the bit.
--
-- The runner wraps the file in one transaction. It changes no schema and
-- writes no data.

-- ─── messages ─────────────────────────────────────────────────────────────
COMMENT ON TABLE messages IS
  'Write-behind (Valkey stream wb:msg); retention by dropping monthly partitions (partitioned_tables.retention). kind: 1 text (ref_id = replied message, optional), 2 image (ref_id = media id), 3 voice (ref_id = media id), 4 GIF (body = provider id), 5 call line (ref_id = calls.id, body = summary JSON), 6 like note (the like''s comment, first line after a match; ref_id = liked item), 7 reaction (ref_id = target message, body = emoji, empty = removed), 8 unsend (ref_id = target message). flags: 1 risky pattern (money, link, phone number or e-mail address; also set with 4 and 128), 2 hidden by moderation, 4 sent after an "are you sure?" warning, 8 body removed after an unsend, 16 view-once photo, 32 view-once photo opened, 64 view-once file deleted, 128 offensive term let through (banned term of severity 2).';
