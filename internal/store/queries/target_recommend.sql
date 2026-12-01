-- name: TargetRecommendJobs :many
SELECT j.id, j.company_id, j.title, j.city, j.job_type, j.jd_text, j.jd_fields,
    j.fetched_at, j.deadline, j.category, c.name AS company, c.aliases AS company_aliases
FROM jobs AS j JOIN companies AS c ON c.id = j.company_id
WHERE j.status = 'open'
    AND j.fetched_at BETWEEN CAST(sqlc.arg(window_start) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
    AND (j.deadline IS NULL OR j.deadline > CAST(sqlc.arg(now_ms) AS INTEGER))
    AND NOT EXISTS (
        SELECT 1 FROM jobs AS newer
        WHERE newer.dedupe_key = j.dedupe_key AND newer.status = 'open'
            AND (newer.fetched_at, newer.id) > (j.fetched_at, j.id)
            AND newer.fetched_at <= CAST(sqlc.arg(now_ms) AS INTEGER)
            AND (newer.deadline IS NULL OR newer.deadline > CAST(sqlc.arg(now_ms) AS INTEGER))
    )
ORDER BY j.fetched_at DESC, j.id DESC LIMIT 300;

-- name: TargetRecommendStart :execrows
UPDATE tasks SET params = json_set(params, '$.started', json('true'))
WHERE id = sqlc.arg(id) AND kind = 'target.recommend.candidates' AND state = 'running'
    AND updated_at = sqlc.arg(leased_at) AND lease_until > CAST(sqlc.arg(now_ms) AS INTEGER)
    AND json_type(params, '$.started') IS NULL AND json_type(params, '$.finished') IS NULL;

-- name: TargetRecommendFinish :execrows
UPDATE tasks SET params = json_set(params, '$.finished', json('true'))
WHERE id = sqlc.arg(id) AND kind = 'target.recommend.candidates' AND state = 'running'
    AND updated_at = sqlc.arg(leased_at) AND lease_until > CAST(sqlc.arg(now_ms) AS INTEGER)
    AND json_type(params, '$.finished') IS NULL;
