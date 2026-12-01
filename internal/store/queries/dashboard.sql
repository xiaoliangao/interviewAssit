-- name: DashboardApplications :many
SELECT a.id, a.channel, a.target_id, t.name AS target_name, a.status, a.applied_at, a.created_at,
  CAST(coalesce((SELECT min(confirmed_at) FROM app_events e WHERE e.application_id = a.id
    AND e.to_status IN ('applied','assessment','interviewing','intent','offer','accepted','declined','rejected')), 0) AS INTEGER) AS first_applied,
  CAST(coalesce((SELECT min(confirmed_at) FROM app_events e WHERE e.application_id = a.id AND e.to_status = 'greeted'), 0) AS INTEGER) AS greeted_at,
  CAST(EXISTS (SELECT 1 FROM messages m WHERE m.application_id = a.id AND m.direction = 'in'
    AND m.received_at <= sqlc.arg(as_of) AND NOT EXISTS (SELECT 1 FROM json_each(m.flags) f
      WHERE f.value IN ('auto_reply','greeting_receipt','peer_read'))) AS INTEGER) AS replied,
  CAST((a.status = 'interviewing' OR
    EXISTS (SELECT 1 FROM app_events e WHERE e.application_id = a.id AND e.confirmed_at <= sqlc.arg(as_of)
      AND e.to_status = 'interviewing') OR
    EXISTS (SELECT 1 FROM interviews i WHERE i.application_id = a.id AND i.kind = 'real'
      AND i.created_at <= sqlc.arg(as_of))) AS INTEGER) AS interviewed,
  CAST((a.status IN ('offer','accepted') OR
    EXISTS (SELECT 1 FROM app_events e WHERE e.application_id = a.id AND e.confirmed_at <= sqlc.arg(as_of)
      AND e.to_status IN ('offer','accepted'))) AS INTEGER) AS offered,
  CAST(coalesce((SELECT resume_score FROM job_scores s WHERE s.job_id = a.job_id AND s.target_id = a.target_id
    AND s.created_at <= sqlc.arg(as_of) ORDER BY s.created_at DESC, s.id DESC LIMIT 1), -1) AS INTEGER) AS resume_score
FROM applications a JOIN targets t ON t.id = a.target_id WHERE a.created_at <= sqlc.arg(as_of)
ORDER BY a.id;

-- name: DashboardCollected :one
SELECT count(*) AS collected, CAST(coalesce(sum(EXISTS (
    SELECT 1 FROM job_scores s WHERE s.job_id = j.id AND s.created_at <= sqlc.arg(as_of)
      AND s.resume_score >= sqlc.arg(threshold) AND s.id = (SELECT newer.id FROM job_scores newer
        WHERE newer.job_id = s.job_id AND newer.target_id = s.target_id AND newer.created_at <= sqlc.arg(as_of)
        ORDER BY newer.created_at DESC, newer.id DESC LIMIT 1)
)), 0) AS INTEGER) AS above_threshold
FROM jobs j WHERE j.created_at >= sqlc.arg(start_at) AND j.created_at <= sqlc.arg(as_of);

-- name: DashboardMonthlyUsage :many
SELECT task, kind, CAST(coalesce(sum(cost_micro_cny), 0) AS INTEGER) AS cost_micro_cny,
       count(*) AS calls, CAST(sum(cost_micro_cny IS NULL) AS INTEGER) AS unknown_price_calls
FROM usage WHERE created_at >= sqlc.arg(start_at) AND created_at < sqlc.arg(end_at)
GROUP BY task, kind ORDER BY task, kind;

-- name: DashboardUpcoming :many
SELECT id, kind, title, starts_at, ends_at, all_day, application_id, job_id, interview_id
FROM agenda_items WHERE done_at IS NULL AND starts_at > sqlc.arg(as_of) AND starts_at < sqlc.arg(end_at)
ORDER BY starts_at, id;
