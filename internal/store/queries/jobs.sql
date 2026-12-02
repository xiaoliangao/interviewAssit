-- name: JobsCompanies :many
SELECT * FROM companies ORDER BY name, id;

-- name: JobsCompanyByID :one
SELECT * FROM companies WHERE id = ?;

-- name: JobsInsertCompany :one
INSERT INTO companies (name, ats, updated_at)
VALUES (sqlc.arg(name), sqlc.narg(ats), sqlc.arg(now_ms)) RETURNING *;

-- name: JobsSetAliases :execrows
UPDATE companies SET aliases = sqlc.arg(aliases), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: JobsSetCompanyStar :execrows
UPDATE companies SET starred_at = sqlc.narg(starred_at), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: JobsByIdentity :one
SELECT * FROM jobs WHERE platform = ? AND external_id = ?;

-- name: JobsByID :one
SELECT * FROM jobs WHERE id = ?;

-- name: JobsByCompany :many
SELECT * FROM jobs WHERE company_id = ?;

-- name: JobsMoveCompany :exec
UPDATE jobs SET company_id = sqlc.arg(company_id), dedupe_key = sqlc.arg(dedupe_key),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms)) WHERE id = sqlc.arg(id);

-- name: JobsInsert :one
INSERT INTO jobs (platform, external_id, url, company_id, title, city, job_type, jd_text, page_fields,
    dedupe_key, fetched_at, created_at, updated_at, source, source_ref, detail, deadline, category)
VALUES (sqlc.arg(platform), sqlc.arg(external_id), sqlc.narg(url), sqlc.arg(company_id), sqlc.arg(title),
    sqlc.narg(city), sqlc.narg(job_type), sqlc.narg(jd_text), sqlc.narg(page_fields), sqlc.arg(dedupe_key),
    sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(source), sqlc.narg(source_ref),
    sqlc.arg(detail), sqlc.narg(deadline), sqlc.narg(category))
RETURNING id;

-- name: JobsUpdate :exec
UPDATE jobs SET url = sqlc.narg(url), company_id = sqlc.arg(company_id), title = sqlc.arg(title),
    city = sqlc.narg(city), job_type = sqlc.narg(job_type),
    dedupe_key = sqlc.arg(dedupe_key), fetched_at = max(fetched_at, sqlc.arg(now_ms)),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms)), source = sqlc.arg(source), source_ref = sqlc.narg(source_ref),
    detail = sqlc.arg(detail), deadline = sqlc.narg(deadline), category = sqlc.narg(category)
WHERE id = sqlc.arg(id);

-- name: JobsUpdateJD :exec
UPDATE jobs SET jd_text = sqlc.narg(jd_text), page_fields = sqlc.narg(page_fields), jd_fields = NULL
WHERE id = sqlc.arg(id);

-- name: JobsRefreshFetch :execrows
UPDATE jobs SET fetched_at = sqlc.arg(now_ms) WHERE id = sqlc.arg(id) AND fetched_at < sqlc.arg(now_ms);

-- name: JobsTouch :execrows
UPDATE jobs SET touched_at = max(coalesce(touched_at, created_at), sqlc.arg(now_ms))
WHERE id = sqlc.arg(id);

-- name: JobsSetStar :execrows
UPDATE jobs SET starred_at = sqlc.narg(starred_at), updated_at = max(updated_at + 1, sqlc.arg(now_ms)),
    touched_at = max(coalesce(touched_at, created_at), sqlc.arg(now_ms)) WHERE id = sqlc.arg(id);

-- name: JobsSetStatus :execrows
UPDATE jobs SET status = sqlc.arg(status), archive_reason = sqlc.arg(archive_reason), updated_at = max(updated_at + 1, sqlc.arg(now_ms)),
    touched_at = max(coalesce(touched_at, created_at), sqlc.arg(now_ms)) WHERE id = sqlc.arg(id);

-- name: JobsList :many
SELECT sqlc.embed(jobs), companies.name AS company, companies.starred_at AS company_starred_at, job_scores.resume_score AS resume_score,
    job_scores.target_score AS target_score, job_scores.detail AS score_detail
FROM jobs JOIN companies ON companies.id = jobs.company_id
LEFT JOIN job_scores ON job_scores.id = (
    SELECT s.id FROM job_scores AS s WHERE s.job_id = jobs.id AND s.target_id = sqlc.arg(target_id)
    ORDER BY s.created_at DESC, s.id DESC LIMIT 1
)
WHERE (sqlc.arg(job_id) = 0 OR jobs.id = sqlc.arg(job_id))
    AND (sqlc.arg(status) = '' OR jobs.status = sqlc.arg(status))
    AND (CAST(sqlc.arg(reply_state) AS TEXT) = '' OR jobs.reply_state = sqlc.arg(reply_state))
    AND (sqlc.arg(starred) = 0 OR jobs.starred_at IS NOT NULL)
    AND (sqlc.arg(category) = '' OR jobs.category = sqlc.arg(category) OR jobs.category IS NULL OR jobs.category = '')
    AND (sqlc.arg(dedupe_key) = '' OR jobs.dedupe_key = sqlc.arg(dedupe_key))
    AND (sqlc.arg(query) = '' OR like(sqlc.arg(query), jobs.title, '!') OR like(sqlc.arg(query), jobs.jd_text, '!'))
    AND (sqlc.arg(fts) = '' OR jobs.id IN (SELECT rowid FROM jobs_fts(sqlc.arg(fts))))
ORDER BY jobs.id;

-- name: JobsRecentApplications :many
SELECT jobs.title, jobs.category, applications.status,
       CAST(coalesce(applications.applied_at, applications.created_at) AS INTEGER) AS applied_at
FROM jobs JOIN applications ON applications.job_id = jobs.id
WHERE jobs.company_id = sqlc.arg(company_id)
    AND (jobs.category = sqlc.arg(category) OR jobs.category IS NULL OR jobs.category = '')
    AND applications.status NOT IN ('draft','greeted')
    AND (applications.status <> 'closed' OR applications.applied_at IS NOT NULL)
    AND coalesce(applications.applied_at, applications.created_at) >= CAST(sqlc.arg(start_ms) AS INTEGER)
    AND coalesce(applications.applied_at, applications.created_at) <= CAST(sqlc.arg(now_ms) AS INTEGER)
ORDER BY applied_at DESC, applications.id DESC;

-- name: JobsCheckCandidates :many
SELECT jobs.* FROM jobs
WHERE (checked_at IS NULL OR checked_at < sqlc.arg(today_ms)
    OR (deadline <= sqlc.arg(now_ms) AND coalesce(check_state, '') <> 'deadline'))
    AND (starred_at IS NOT NULL OR (status = 'open' AND NOT EXISTS (
        SELECT 1 FROM applications WHERE applications.job_id = jobs.id AND applications.status NOT IN ('draft','greeted')
          AND (applications.status <> 'closed' OR applications.applied_at IS NOT NULL)
    )))
ORDER BY deadline IS NULL, deadline, id;

-- name: JobsCheckRecord :execrows
UPDATE jobs SET checked_at = sqlc.arg(now_ms), check_state = sqlc.arg(check_state),
    status = sqlc.arg(status), updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id);

-- name: JobsArchiveInactive :many
UPDATE jobs SET status = 'archived', archive_reason = sqlc.arg(archive_reason), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE status = 'open' AND starred_at IS NULL AND max(jobs.created_at, coalesce(jobs.touched_at, jobs.created_at)) < sqlc.arg(before_ms)
    AND NOT EXISTS (
        SELECT 1 FROM applications WHERE applications.job_id = jobs.id AND applications.status NOT IN ('draft','greeted')
          AND (applications.status <> 'closed' OR applications.applied_at IS NOT NULL)
    )
RETURNING id;

-- name: JobsStarredOpen :many
SELECT jobs.* FROM jobs WHERE company_id = ? AND status = 'open' AND starred_at IS NOT NULL
    AND NOT EXISTS (
        SELECT 1 FROM applications WHERE applications.job_id = jobs.id AND applications.status NOT IN ('draft','greeted')
          AND (applications.status <> 'closed' OR applications.applied_at IS NOT NULL)
    )
ORDER BY starred_at DESC, id;

-- name: JobsWatchDeadlines :many
SELECT jobs.id AS job_id, companies.id AS company_id, companies.name AS company
FROM jobs JOIN companies ON companies.id = jobs.company_id
WHERE companies.starred_at IS NOT NULL AND jobs.status = 'open'
    AND jobs.deadline > sqlc.arg(now_ms) AND jobs.deadline <= sqlc.arg(until_ms)
    AND NOT EXISTS (
        SELECT 1 FROM applications WHERE applications.job_id = jobs.id AND applications.status NOT IN ('draft','greeted')
          AND (applications.status <> 'closed' OR applications.applied_at IS NOT NULL)
    )
ORDER BY company_id, job_id;

-- name: JobsWatchByKey :one
SELECT * FROM proposals WHERE kind = 'jobs.watch'
    AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key)
ORDER BY id LIMIT 1;

-- name: JobsRefreshWatch :exec
UPDATE proposals SET items = sqlc.arg(items), status = 'pending', decided_at = NULL,
    updated_at = max(updated_at + 1, sqlc.arg(now_ms)) WHERE id = sqlc.arg(id);

-- name: JobsSetCollectRule :one
UPDATE schedules SET rule = sqlc.arg(rule), enabled = sqlc.arg(enabled), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) RETURNING *;

-- name: JobsExpireDue :many
UPDATE jobs SET status = 'expired', check_state = 'deadline', checked_at = sqlc.arg(now_ms),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE status = 'open' AND deadline <= sqlc.arg(now_ms)
RETURNING id;

-- name: JobsDailyPageCandidates :many
WITH candidates AS (
    SELECT j.id, j.platform, row_number() OVER (PARTITION BY (j.platform = 'boss')
        ORDER BY j.checked_at, j.deadline IS NULL, j.deadline, j.id) AS position
    FROM jobs j
    WHERE j.status = 'open' AND j.url IS NOT NULL AND j.url <> ''
        AND (j.deadline IS NULL OR j.deadline > sqlc.arg(now_ms))
        AND (j.checked_at IS NULL OR j.checked_at < sqlc.arg(today_ms))
        AND (j.starred_at IS NOT NULL OR j.greeted_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM applications a WHERE a.job_id = j.id
                AND a.status IN ('draft','greeted','applied','assessment','interviewing','intent','offer')
        ))
)
SELECT jobs.* FROM jobs JOIN candidates c ON c.id = jobs.id
WHERE c.position <= CASE WHEN c.platform = 'boss' THEN CAST(sqlc.arg(boss_limit) AS INTEGER)
                        ELSE CAST(sqlc.arg(other_limit) AS INTEGER) END
ORDER BY jobs.checked_at, jobs.deadline IS NULL, jobs.deadline, jobs.id;

-- name: JobsReserveDailyCheck :execrows
INSERT OR REPLACE INTO settings (key, value, updated_at)
SELECT CAST(sqlc.arg(key) AS TEXT), CAST(used + 1 AS TEXT), CAST(sqlc.arg(now_ms) AS INTEGER)
FROM (SELECT coalesce(max(CAST(settings.value AS INTEGER)), 0) AS used FROM settings
      WHERE settings.key = sqlc.arg(key) AND settings.updated_at >= sqlc.arg(today_ms)) AS counter
WHERE used < CAST(sqlc.arg(max_checks) AS INTEGER) AND EXISTS (
    SELECT 1 FROM jobs j WHERE j.id = sqlc.arg(job_id) AND j.status = 'open'
        AND j.updated_at = sqlc.arg(job_updated_at) AND j.checked_at IS sqlc.narg(checked_at)
);
