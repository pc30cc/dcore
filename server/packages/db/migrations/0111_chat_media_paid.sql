-- 0111 - Sending photos and voice messages in a chat comes with a paid plan.
--
-- The two switches exist since chat media does (on unless a plan turns them
-- off). Here the free plan turns them off, unless the panel already said
-- something for it. The panel changes them per plan at any time; who is on
-- the free plan still sees and hears what they are sent.
--
-- The runner wraps the file in one transaction. A second run changes nothing.

INSERT INTO plan_features (plan_id, feature, value)
SELECT p.id, f.feature, 'false'::jsonb
  FROM plans p
 CROSS JOIN (VALUES ('chat_photos'), ('chat_voice')) AS f(feature)
 WHERE p.key = 'free'
ON CONFLICT (plan_id, feature) DO NOTHING;
