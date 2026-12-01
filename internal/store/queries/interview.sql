-- name: InterviewGet :one
SELECT * FROM interviews WHERE id = ?;

-- name: InterviewCreateMock :one
INSERT INTO interviews (application_id, kind, mode, meta, transcript_path, created_at, updated_at)
VALUES (sqlc.narg(application_id), 'mock', sqlc.arg(mode), sqlc.arg(meta), NULL, sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: InterviewSetTranscript :exec
UPDATE interviews SET transcript_path = ? WHERE id = ? AND kind = 'mock';

-- name: InterviewSaveMeta :exec
UPDATE interviews SET meta = sqlc.arg(meta), updated_at = max(updated_at, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND kind = 'mock';

-- name: InterviewEndMock :exec
UPDATE interviews
SET ended_at = sqlc.arg(now_ms), updated_at = max(updated_at, sqlc.arg(now_ms)), duration_s = sqlc.arg(duration_s)
WHERE id = sqlc.arg(id) AND kind = 'mock' AND ended_at IS NULL;

-- name: InterviewSaveReview :exec
UPDATE interviews SET review = sqlc.arg(review), updated_at = max(updated_at, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND kind = 'mock';

-- name: InterviewSaveRecap :execrows
UPDATE interviews SET recap = sqlc.arg(recap), updated_at = max(updated_at, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: InterviewHistory :many
SELECT * FROM interviews
WHERE application_id = sqlc.arg(application_id)
  AND id <> sqlc.arg(except_id) AND (recap IS NOT NULL OR review IS NOT NULL)
  AND (sqlc.arg(before_ms) = 0 OR coalesce(scheduled_at, created_at) <= sqlc.arg(before_ms))
ORDER BY coalesce(scheduled_at, created_at) DESC, id DESC;

-- name: InterviewUpcoming :many
SELECT i.*, coalesce(j.title, '') AS job_title, coalesce(c.name, '') AS company,
       CAST(CASE WHEN json_type(i.meta, '$.format') = 'text'
                 THEN json_extract(i.meta, '$.format') ELSE '' END AS TEXT) AS format
FROM interviews i
LEFT JOIN applications a ON a.id = i.application_id
LEFT JOIN jobs j ON j.id = a.job_id
LEFT JOIN companies c ON c.id = j.company_id
WHERE i.kind IN ('real', 'assessment') AND i.scheduled_at < sqlc.arg(until_ms)
  AND (i.scheduled_at >= sqlc.arg(from_ms)
       OR i.scheduled_at + coalesce(i.duration_s, 0) * 1000 > sqlc.arg(from_ms))
ORDER BY i.scheduled_at, i.id;

-- name: InterviewMocks :many
SELECT i.id, i.application_id,
       coalesce(c.name, '') AS company, coalesce(j.title, '') AS job_title,
       CAST(coalesce(i.mode, 'text') AS TEXT) AS mode,
       CAST(coalesce(nullif(json_extract(i.meta, '$.starts_at'), 0), i.created_at) AS INTEGER) AS started_at,
       i.ended_at,
       CAST(coalesce(json_array_length(i.meta, '$.visits'), 0) AS INTEGER) AS questions,
       CAST(coalesce(json_type(i.meta, '$.practice') = 'object', 0) AS INTEGER) AS practice
FROM interviews i
LEFT JOIN applications a ON a.id = i.application_id
LEFT JOIN jobs j ON j.id = a.job_id
LEFT JOIN companies c ON c.id = j.company_id
WHERE i.kind = 'mock'
ORDER BY started_at DESC, i.id DESC;

-- name: InterviewPreviousApplications :many
SELECT old.id, old.applied_at, j.title, t.name AS target_name
FROM applications old JOIN jobs j ON j.id = old.job_id JOIN targets t ON t.id = old.target_id
WHERE j.company_id = sqlc.arg(company_id) AND old.id <> sqlc.arg(application_id)
  AND old.applied_at IS NOT NULL AND old.applied_at <= sqlc.arg(before_ms)
ORDER BY old.applied_at DESC, old.id DESC;

-- name: InterviewPlatformResumes :many
SELECT s.* FROM snapshots s JOIN applications a ON a.id = s.application_id
WHERE s.kind = 'resume' AND s.origin = 'platform' AND a.channel = 'boss'
ORDER BY s.created_at DESC, s.id DESC;

-- name: InterviewFrozenVersions :many
SELECT content FROM resume_versions
WHERE target_id = sqlc.arg(target_id) AND frozen_at IS NOT NULL
ORDER BY id DESC;

-- name: InterviewPutEmptyBrief :exec
INSERT INTO application_briefs (application_id, content, model, prompt_version, updated_at)
VALUES (sqlc.arg(application_id), '{}', sqlc.arg(model), sqlc.arg(prompt_version), sqlc.arg(now_ms))
ON CONFLICT (application_id) DO NOTHING;

-- name: InterviewSetBrief :exec
UPDATE application_briefs
SET content = json_set(content, '$.brief', json(sqlc.arg(brief))),
    model = sqlc.arg(model), prompt_version = sqlc.arg(prompt_version), updated_at = sqlc.arg(now_ms)
WHERE application_id = sqlc.arg(application_id);

-- name: InterviewGetBrief :one
SELECT CAST(json_extract(content, '$.brief') AS TEXT) AS brief
FROM application_briefs
WHERE application_id = ? AND json_type(content, '$.brief') = 'object';

-- name: InterviewTraceCost :one
SELECT CAST(coalesce(sum(cost_micro_cny), 0) AS INTEGER) FROM usage
WHERE trace_id = ? AND cost_micro_cny IS NOT NULL;

-- name: InterviewSwitchText :exec
UPDATE interviews SET mode = 'text', meta = sqlc.arg(meta), updated_at = max(updated_at, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND kind = 'mock' AND ended_at IS NULL;
