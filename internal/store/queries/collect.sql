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

-- name: CollectKnownBOSSJobs :many
SELECT external_id, CASE WHEN detail = 'full' AND trim(coalesce(jd_text, ''), char(9,10,13,32)) <> ''
    THEN 1 ELSE 0 END AS has_full
FROM jobs
WHERE platform = 'boss' AND external_id IN (SELECT value FROM json_each(sqlc.arg(search_ids)));

-- name: CollectBOSSBackfill :many
SELECT id, external_id, url, city, job_type, page_fields, deadline, category
FROM jobs
WHERE platform = 'boss' AND detail = 'summary' AND status = 'open'
    AND NOT EXISTS (SELECT 1 FROM job_marks m WHERE m.platform = jobs.platform AND m.external_id = jobs.external_id)
    AND (deadline IS NULL OR deadline > sqlc.arg(now_ms))
    AND coalesce(url, '') <> ''
    AND external_id NOT IN (SELECT value FROM json_each(sqlc.arg(search_ids)))
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(max_rows);


-- name: CollectMarkedIDs :many
SELECT DISTINCT external_id FROM job_marks WHERE platform = 'boss'
    AND external_id IN (SELECT value FROM json_each(sqlc.arg(search_ids)));

-- name: CollectIsMarked :one
SELECT EXISTS(SELECT 1 FROM job_marks WHERE platform = 'boss' AND external_id = ?);
