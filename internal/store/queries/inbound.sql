-- name: InboundHasMailAccounts :one
SELECT EXISTS (SELECT 1 FROM mail_accounts);

-- name: InboundHasRecentBossChat :one
SELECT EXISTS (
    SELECT 1 FROM jobs j WHERE j.platform = 'boss' AND j.status <> 'archived'
      AND (j.greeted_at >= CAST(sqlc.arg(since_ms) AS INTEGER) OR EXISTS (
        SELECT 1 FROM applications a JOIN messages m ON m.application_id=a.id
        WHERE a.job_id=j.id AND a.channel='boss' AND m.channel='boss' AND m.received_at >= CAST(sqlc.arg(since_ms) AS INTEGER)
      ))
);

-- name: InboundAccounts :many
SELECT m.*, CAST(coalesce(json_extract(s.value, '$'), '') AS TEXT) AS last_error
FROM mail_accounts AS m
LEFT JOIN settings AS s ON s.key = 'inbound.mail.error:' || m.id
ORDER BY m.id;

-- name: InboundAccount :one
SELECT * FROM mail_accounts WHERE id = ?;

-- name: InboundInsertAccount :one
INSERT INTO mail_accounts (address, imap_host, created_at, updated_at)
VALUES (?, ?, ?, ?) ON CONFLICT (address) DO NOTHING RETURNING *;

-- name: InboundAdvanceAccount :execrows
UPDATE mail_accounts SET cursors = ?, synced_at = ?, updated_at = ?
WHERE id = ? AND address = ? AND created_at = ?;

-- name: InboundDetachMessages :many
UPDATE messages SET account_id = NULL WHERE account_id = ? RETURNING id;

-- name: InboundDeleteAccount :exec
DELETE FROM mail_accounts WHERE id = ?;

-- name: InboundDeleteSetting :exec
DELETE FROM settings WHERE key = ?;

-- name: InboundCompanyURLs :many
SELECT CAST(careers_url AS TEXT) AS url FROM companies WHERE careers_url IS NOT NULL;

-- name: InboundInsertMessage :one
INSERT INTO messages (channel, thread_key, direction, application_id, body, parsed, received_at, created_at,
                      source_key, account_id, sender, subject, flags)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (source_key) WHERE source_key IS NOT NULL DO NOTHING
RETURNING id;

-- name: InboundPendingSignals :many
SELECT id FROM messages
WHERE signal_at IS NULL AND direction = 'in' AND source_key IS NOT NULL
  AND channel = sqlc.arg(channel) AND id > sqlc.arg(after_id)
ORDER BY id LIMIT 100;

-- name: InboundBossApplications :many
SELECT a.id FROM applications AS a JOIN jobs AS j ON j.id = a.job_id
WHERE j.platform = 'boss' AND j.external_id = ? AND a.channel = 'boss'
ORDER BY a.id LIMIT 2;

-- name: InboundBossThreadApplications :many
SELECT DISTINCT CAST(application_id AS INTEGER) AS application_id FROM messages
WHERE channel = 'boss' AND thread_key = ? AND application_id IS NOT NULL
ORDER BY application_id LIMIT 2;

-- name: InboundBossPendingRead :one
SELECT EXISTS (
    SELECT 1 FROM messages WHERE channel = 'boss' AND thread_key = ? AND direction = 'out'
    AND NOT EXISTS (SELECT 1 FROM json_each(messages.flags) WHERE value = 'peer_read')
);

-- name: InboundBossMessageByKey :one
SELECT id FROM messages
WHERE source_key = sqlc.narg(source_key)
   OR (channel = 'boss' AND thread_key = sqlc.arg(thread_key) AND direction = sqlc.arg(direction)
       AND json_extract(parsed, '$.boss_key') = sqlc.arg(boss_key))
ORDER BY (source_key IS NOT NULL) DESC, id
LIMIT 1;

-- name: InboundUpdateBossMessage :one
UPDATE messages SET
  source_key = coalesce(source_key, sqlc.narg(source_key)),
  sender = coalesce(sender, sqlc.narg(sender)),
  application_id = coalesce(application_id, sqlc.narg(application_id)),
  flags = (SELECT json_group_array(flag) FROM (
      SELECT value AS flag FROM json_each(messages.flags)
      UNION SELECT value AS flag FROM json_each(sqlc.arg(flags))
  ))
WHERE id = sqlc.arg(id)
  AND (source_key IS NULL
       OR (sender IS NULL AND sqlc.narg(sender) IS NOT NULL)
       OR (application_id IS NULL AND sqlc.narg(application_id) IS NOT NULL)
       OR EXISTS (SELECT value FROM json_each(sqlc.arg(flags))
                  EXCEPT SELECT value FROM json_each(messages.flags)))
RETURNING id;

-- name: InboundScheduledTask :one
SELECT id FROM tasks
WHERE kind = ? AND json_extract(params, '$.periodic') = 1
  AND state IN ('queued', 'running', 'waiting_user')
ORDER BY id DESC LIMIT 1;

-- name: InboundOutwardEmailCount :one
SELECT count(*) FROM outward_actions WHERE kind = 'email';
