-- name: AssistantSuggestionCounts :one
SELECT (SELECT count(*) FROM claims WHERE status = 'confirmed') AS claims,
       (SELECT count(*) FROM interviews
          WHERE scheduled_at >= CAST(sqlc.arg(now_ms) AS INTEGER)
            AND scheduled_at <= CAST(sqlc.arg(interview_end) AS INTEGER)) AS interviews,
       (SELECT count(*) FROM jobs
          WHERE created_at >= CAST(sqlc.arg(job_start) AS INTEGER)
            AND created_at <= CAST(sqlc.arg(now_ms) AS INTEGER)) AS new_jobs,
       (SELECT count(*) FROM jobs) AS jobs;

-- name: AssistantUnansweredApplications :one
SELECT count(*) FROM applications
WHERE applications.status = 'applied' AND applications.applied_at < CAST(sqlc.arg(cutoff) AS INTEGER)
  AND NOT EXISTS (
    SELECT 1 FROM app_events AS event
    WHERE event.application_id = applications.id AND event.created_at >= applications.applied_at
      AND event.id IS NOT (
        SELECT initial.id FROM app_events AS initial
        WHERE initial.application_id = applications.id AND initial.created_at >= applications.applied_at
          AND initial.to_status = 'applied' AND coalesce(initial.from_status, '') <> 'applied'
        ORDER BY initial.created_at, initial.id LIMIT 1
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM messages AS incoming
    WHERE incoming.direction = 'in' AND incoming.received_at >= applications.applied_at
      AND (incoming.application_id = applications.id OR (
        incoming.application_id IS NULL AND EXISTS (
          SELECT 1 FROM messages AS attached WHERE attached.application_id = applications.id
            AND attached.channel = incoming.channel AND attached.thread_key = incoming.thread_key
            AND attached.account_id IS incoming.account_id
        )
      ))
      AND NOT EXISTS (
        SELECT 1 FROM json_each(incoming.flags) WHERE value IN ('auto_reply', 'greeting_receipt', 'peer_read')
      )
  );

-- name: AssistantStartSuggestions :execrows
UPDATE tasks SET params = json_set(params, '$.started', json('true'))
WHERE id = sqlc.arg(id) AND kind = 'agent_suggest' AND state = 'running'
  AND lease_until > CAST(sqlc.arg(now_ms) AS INTEGER) AND json_type(params, '$.started') IS NULL;

-- name: AssistantFinishSuggestions :execrows
UPDATE tasks SET idempotency_key = CASE WHEN CAST(sqlc.arg(failed) AS INTEGER) THEN idempotency_key ELSE NULL END,
    params = CASE WHEN CAST(sqlc.arg(failed) AS INTEGER) THEN json_set(params, '$.failed', json('true')) ELSE params END
WHERE id = sqlc.arg(id) AND kind = 'agent_suggest' AND state = 'running'
  AND lease_until > CAST(sqlc.arg(now_ms) AS INTEGER) AND idempotency_key IS NOT NULL;
