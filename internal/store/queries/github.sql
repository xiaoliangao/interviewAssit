-- name: GitHubRepos :many
SELECT * FROM github_repos ORDER BY full_name COLLATE NOCASE, id;

-- name: GitHubRepo :one
SELECT * FROM github_repos WHERE id = ?;

-- name: GitHubUpsertRepo :one
INSERT INTO github_repos (full_name, meta)
VALUES (sqlc.arg(full_name), json_object('remote', json(sqlc.arg(remote))))
ON CONFLICT (full_name) DO UPDATE SET
  meta = json_set(github_repos.meta, '$.remote', json_extract(excluded.meta, '$.remote'))
RETURNING id;

-- name: GitHubInsertUpload :one
INSERT INTO github_repos (full_name, meta) VALUES (?, ?) RETURNING id;

-- name: GitHubSaveRepo :exec
UPDATE github_repos SET selected = sqlc.arg(selected), meta = sqlc.arg(meta), synced_at = sqlc.narg(synced_at)
WHERE id = sqlc.arg(id);

-- name: GitHubForgetRepos :exec
DELETE FROM github_repos WHERE json_type(meta, '$.upload') IS NULL;

-- name: GitHubRunningExtraction :one
SELECT id FROM tasks WHERE kind = 'github.extract' AND state IN ('queued', 'running')
  AND CAST(json_extract(params, '$.repo_id') AS INTEGER) = CAST(sqlc.arg(repo_id) AS INTEGER)
  AND json_extract(params, '$.version') = sqlc.arg(version)
ORDER BY id DESC LIMIT 1;

-- name: GitHubInsertClaim :one
INSERT INTO claims (code, experience_id, text, has_metric, status, created_at, updated_at)
VALUES ('pending:github', ?, ?, ?, 'confirmed', ?, ?) RETURNING id;

-- name: GitHubInsertClaimSource :one
INSERT INTO claim_sources (claim_id, kind, ref, excerpt, created_at, ability_code_verified)
SELECT sqlc.arg(claim_id), sqlc.arg(kind), sqlc.arg(ref), sqlc.narg(excerpt), sqlc.arg(created_at), sqlc.arg(ability_code_verified)
WHERE NOT EXISTS (
  SELECT 1 FROM claim_sources
  WHERE claim_id = sqlc.arg(claim_id) AND kind = sqlc.arg(kind) AND ref = sqlc.arg(ref)
)
RETURNING id;

-- name: GitHubVerifyClaimSource :one
UPDATE claim_sources SET excerpt = sqlc.narg(excerpt), ability_code_verified = 1
WHERE claim_sources.id = (SELECT min(found.id) FROM claim_sources AS found WHERE found.claim_id = sqlc.arg(claim_id)
  AND found.kind = sqlc.arg(kind) AND found.ref = sqlc.arg(ref))
AND (ability_code_verified <> 1 OR excerpt IS NOT sqlc.narg(excerpt))
RETURNING id;

-- name: GitHubClaimBacked :one
SELECT EXISTS(SELECT 1 FROM claim_sources WHERE claim_id = ? AND kind IN ('github','upload'));

-- name: GitHubUnbackedCard :one
SELECT id FROM proposals
WHERE kind = 'github.unbacked' AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key)
ORDER BY id LIMIT 1;
