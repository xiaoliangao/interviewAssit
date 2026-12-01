-- name: WebInsertCitation :one
INSERT INTO web_citations (url, title, excerpt, conversation_id, task_id, created_at)
VALUES (?, ?, ?, ?, ?, ?) RETURNING id;

-- name: WebCitation :one
SELECT id, url, title, excerpt FROM web_citations WHERE id = ?;

-- name: WebSearchUsageToday :many
SELECT provider, count(*) AS total FROM usage
WHERE kind = 'search' AND created_at >= sqlc.arg(day_start) AND created_at < sqlc.arg(day_end)
GROUP BY provider;

-- name: WebImportedJob :one
SELECT j.id, c.name AS company, j.title, j.city, j.source, j.source_ref,
       s.resume_score, s.target_score
FROM jobs j
JOIN companies c ON c.id = j.company_id
LEFT JOIN job_scores s ON s.id = (
  SELECT latest.id FROM job_scores latest
  WHERE latest.job_id = j.id AND latest.target_id = sqlc.arg(target_id)
  ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
)
WHERE j.id = sqlc.arg(job_id);
