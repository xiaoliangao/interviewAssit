-- name: OfferApplication :one
SELECT a.id, a.job_id, a.target_id, a.status, a.updated_at, t.job_type, j.platform, j.external_id,
       j.title, c.name AS company
FROM applications a JOIN targets t ON t.id = a.target_id
JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE a.id = ?;

-- name: OfferExtractMessage :one
SELECT * FROM messages WHERE id = ?;

-- name: OfferByApplication :one
SELECT * FROM offers WHERE application_id = ?;

-- name: OfferByID :one
SELECT * FROM offers WHERE id = ?;

-- name: SaveOfferFields :one
INSERT INTO offers (application_id, job_type, fields, deadline, decision, decided_at, created_at, updated_at)
VALUES (sqlc.arg(application_id), sqlc.arg(job_type), sqlc.arg(fields), sqlc.narg(deadline),
        sqlc.arg(decision), sqlc.narg(decided_at), sqlc.arg(now_ms), sqlc.arg(now_ms))
ON CONFLICT(application_id) DO UPDATE SET job_type = excluded.job_type, fields = excluded.fields,
    deadline = excluded.deadline, updated_at = max(offers.updated_at + 1, excluded.updated_at)
RETURNING *;

-- name: OfferComparison :many
SELECT o.*, a.status AS application_status, j.title, c.name AS company,
       CAST(coalesce(s.id, 0) AS INTEGER) AS score_id,
       CAST(coalesce(s.target_score, -1) AS INTEGER) AS target_score
FROM offers o JOIN applications a ON a.id = o.application_id
JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
LEFT JOIN job_scores s ON s.id = (SELECT id FROM job_scores
    WHERE job_id = a.job_id AND target_id = a.target_id ORDER BY created_at DESC, id DESC LIMIT 1)
WHERE o.job_type = sqlc.arg(job_type) AND (sqlc.arg(target_id) = 0 OR a.target_id = sqlc.arg(target_id))
ORDER BY o.id;

-- name: OfferOtherPending :many
SELECT o.id, o.application_id, o.updated_at, a.updated_at AS application_updated_at, j.title, c.name AS company
FROM offers o JOIN applications a ON a.id = o.application_id
JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE a.target_id = sqlc.arg(target_id) AND o.id <> sqlc.arg(offer_id)
  AND o.decision = 'pending' AND a.status IN ('offer', 'intent')
ORDER BY o.id;

-- name: OfferFutureInterviews :many
SELECT i.id, a.id AS application_id, i.round, i.scheduled_at, i.updated_at, a.updated_at AS application_updated_at,
       j.title, c.name AS company
FROM interviews i JOIN applications a ON a.id = i.application_id
JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE a.target_id = sqlc.arg(target_id) AND a.id <> sqlc.arg(accepted_application_id)
  AND a.status NOT IN ('draft','greeted','accepted','declined','closed','rejected')
  AND i.kind = 'real' AND i.scheduled_at > sqlc.arg(now_ms) AND i.ended_at IS NULL
  AND json_extract(i.meta, '$.canceled_at') IS NULL
ORDER BY i.scheduled_at, i.id;

-- name: OfferInterview :one
SELECT * FROM interviews WHERE id = ?;

-- name: OfferRecipientMessage :many
SELECT id, channel, thread_key, flags FROM messages
WHERE application_id = sqlc.arg(application_id) AND (direction = 'in' OR channel = 'boss')
ORDER BY received_at DESC, id DESC;

-- name: OfferEvidenceEvent :one
SELECT id, basis, message_id FROM app_events
WHERE application_id = sqlc.arg(application_id) AND to_status IN ('offer','intent')
  AND ((sqlc.arg(message_id) > 0 AND message_id = sqlc.arg(message_id))
       OR (sqlc.arg(message_id) = 0 AND quote = sqlc.arg(quote)))
ORDER BY id DESC LIMIT 1;

-- name: FinishOtherOfferReminders :many
UPDATE agenda_items SET done_at = sqlc.arg(now_ms), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE kind = 'offer_reply' AND application_id = sqlc.arg(application_id) AND done_at IS NULL
  AND id <> sqlc.arg(keep_id)
RETURNING id;

-- name: SetOfferDecision :exec
UPDATE offers SET decision = sqlc.arg(decision), decided_at = sqlc.arg(now_ms),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND decision = 'pending';

-- name: CancelOfferInterview :execrows
UPDATE interviews SET meta = json_set(coalesce(meta, '{}'), '$.canceled_at', CAST(sqlc.arg(now_ms) AS INTEGER),
                    '$.offer_closeout_plan_id', CAST(sqlc.arg(plan_id) AS INTEGER)),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND updated_at = sqlc.arg(expected_version) AND kind = 'real'
  AND scheduled_at > sqlc.arg(now_ms) AND ended_at IS NULL AND json_extract(meta, '$.canceled_at') IS NULL;

-- name: FinishOfferInterviewReminders :many
UPDATE agenda_items SET done_at = sqlc.arg(now_ms), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE kind = 'interview' AND interview_id = sqlc.arg(interview_id) AND done_at IS NULL RETURNING id;

-- name: OfferExistingChatAction :one
SELECT * FROM outward_actions WHERE kind = 'chat' AND dedupe_key = ?
ORDER BY id DESC LIMIT 1;

-- name: OfferCardForPlan :one
SELECT id FROM proposals WHERE kind = 'offers.closeout' AND json_extract(items, '$.dedupe_key') = ?
ORDER BY id DESC LIMIT 1;

-- name: ReactivateOfferReminder :exec
UPDATE agenda_items SET done_at = NULL, reminded_at = NULL, updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND kind = 'offer_reply' AND application_id = sqlc.arg(application_id) AND done_at IS NOT NULL;
