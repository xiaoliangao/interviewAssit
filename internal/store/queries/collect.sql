-- name: CollectStarredSites :many
SELECT name, coalesce(careers_url, '') AS url
FROM companies
WHERE starred_at IS NOT NULL AND coalesce(careers_url, '') <> ''
ORDER BY name;

-- name: CollectListRule :one
SELECT coalesce(list_rule, '') AS list_rule FROM site_playbooks WHERE key = ?;

-- name: SaveCollectListRule :one
INSERT INTO site_playbooks (key, list_rule, verified_at, created_at, updated_at)
VALUES (sqlc.arg(key), sqlc.arg(list_rule), sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(now_ms))
ON CONFLICT(key) DO UPDATE SET list_rule = excluded.list_rule,
verified_at = excluded.verified_at, updated_at = excluded.updated_at
RETURNING id;

-- name: SaveCollectSetting :exec
INSERT INTO settings (key, value, updated_at)
VALUES (?, ?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
