-- name: ApplicationInsert :execrows
INSERT INTO applications (job_id, target_id, channel, status, created_at, updated_at)
VALUES (sqlc.arg(job_id), sqlc.arg(target_id), sqlc.arg(channel), 'draft', sqlc.arg(now_ms), sqlc.arg(now_ms))
ON CONFLICT (job_id, target_id) DO NOTHING;

-- name: ApplicationByJob :one
SELECT * FROM applications WHERE job_id = ? AND target_id = ?;

-- name: ApplicationGet :one
SELECT * FROM applications WHERE id = ?;

-- name: ApplicationList :many
SELECT sqlc.embed(applications), jobs.title, companies.name AS company, jobs.url, jobs.platform
FROM applications JOIN jobs ON jobs.id = applications.job_id JOIN companies ON companies.id = jobs.company_id
WHERE (sqlc.arg(target_id) = 0 OR applications.target_id = sqlc.arg(target_id))
  AND (sqlc.arg(status) = '' OR applications.status = sqlc.arg(status))
ORDER BY applications.updated_at DESC, applications.id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: ApplicationDetail :one
SELECT sqlc.embed(applications), jobs.title, companies.name AS company, jobs.url, jobs.platform
FROM applications JOIN jobs ON jobs.id = applications.job_id JOIN companies ON companies.id = jobs.company_id
WHERE applications.id = ?;

-- name: ApplicationEvents :many
SELECT * FROM app_events WHERE application_id = ? ORDER BY id DESC;

-- name: ApplicationUpdateStatus :exec
UPDATE applications
SET status = sqlc.arg(status), applied_at = sqlc.narg(applied_at),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: ApplicationUpdateResume :execrows
UPDATE applications SET resume_version_id = sqlc.arg(resume_version_id),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND resume_version_id IS NOT sqlc.arg(resume_version_id);

-- name: ApplicationUpdateManualChannel :execrows
UPDATE applications SET channel = sqlc.arg(channel), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND channel <> sqlc.arg(channel);

-- name: ApplicationAppendEvent :one
INSERT INTO app_events (application_id, from_status, to_status, basis, quote, confirmed_at, created_at)
VALUES (sqlc.arg(application_id), sqlc.arg(from_status), sqlc.arg(to_status), sqlc.arg(basis),
        sqlc.narg(quote), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: ApplicationSnapshot :one
SELECT * FROM snapshots WHERE id = ? AND application_id = ?;

-- name: ApplicationResumeTarget :one
SELECT target_id FROM resume_versions WHERE id = ?;

-- name: ApplicationDuplicates :many
SELECT jobs.id AS job_id, jobs.title, companies.name AS company, jobs.city, jobs.url, jobs.platform,
       applications.id AS application_id
FROM jobs JOIN companies ON companies.id = jobs.company_id
LEFT JOIN applications ON applications.job_id = jobs.id AND applications.target_id = sqlc.arg(target_id)
WHERE (lower(companies.name) = lower(sqlc.arg(company))
       OR EXISTS (SELECT 1 FROM json_each(companies.aliases) WHERE lower(json_each.value) = lower(sqlc.arg(company))))
  AND lower(replace(replace(trim(jobs.title), ' ', ''), char(12288), '')) = sqlc.arg(title_key)
ORDER BY applications.id IS NULL, jobs.id;

-- name: ApplicationManualStale :many
SELECT applications.id, jobs.title, companies.name AS company, applications.updated_at
FROM applications JOIN jobs ON jobs.id = applications.job_id JOIN companies ON companies.id = jobs.company_id
WHERE applications.applied_at IS NOT NULL
  AND applications.status NOT IN ('draft','greeted','accepted','declined','rejected','closed')
  AND (applications.channel = 'manual' OR (jobs.platform = 'manual' AND jobs.source = 'manual')
       OR EXISTS (SELECT 1 FROM settings WHERE key = 'apply.manual.' || applications.id))
  AND coalesce((SELECT max(confirmed_at) FROM app_events WHERE application_id = applications.id),
               applications.applied_at, applications.created_at) <= sqlc.arg(cutoff)
  AND NOT EXISTS (SELECT 1 FROM proposals WHERE kind = 'application.stale'
      AND json_extract(items, '$.dedupe_key') = 'application.stale:' || applications.id)
ORDER BY applications.id;

-- name: ApplicationQuotaUsed :one
SELECT count(*) FROM outward_actions
WHERE kind = sqlc.arg(kind) AND created_at >= sqlc.arg(from_ms) AND created_at < sqlc.arg(until_ms)
  AND state NOT IN ('failed','canceled');

-- name: ApplicationRuleCompany :one
SELECT * FROM companies WHERE id = ?;

-- name: ApplicationSetCompanyRules :exec
UPDATE companies SET rules = sqlc.arg(rules), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: ApplicationSetReferral :exec
UPDATE companies SET referral = sqlc.narg(referral), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: ApplicationReferrals :many
SELECT * FROM companies WHERE referral IS NOT NULL ORDER BY id;

-- name: ApplicationReminderExists :one
SELECT count(*) FROM proposals
WHERE kind = sqlc.arg(kind) AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key);

-- name: ApplicationLatestScore :one
SELECT target_score FROM job_scores WHERE job_id = ? AND target_id = ?
ORDER BY created_at DESC, id DESC LIMIT 1;

-- name: ApplicationAlternatives :many
SELECT jobs.id, jobs.starred_at,
  (SELECT score.target_score FROM job_scores AS score
   WHERE score.job_id = jobs.id AND score.target_id = sqlc.arg(target_id)
   ORDER BY score.created_at DESC, score.id DESC LIMIT 1) AS job_score
FROM jobs
WHERE jobs.company_id = sqlc.arg(company_id) AND jobs.id <> sqlc.arg(job_id)
  AND jobs.status = 'open'
  AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = jobs.id
    AND (a.applied_at IS NOT NULL OR a.status IN (
      'applied','assessment','interviewing','intent','offer','accepted','declined','rejected')))
ORDER BY jobs.starred_at IS NULL, job_score DESC, jobs.id;
