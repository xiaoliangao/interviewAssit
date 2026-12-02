-- name: FeedSources :many
SELECT * FROM feed_sources ORDER BY id;

-- name: FeedSource :one
SELECT * FROM feed_sources WHERE id=?;

-- name: FeedAddSource :one
INSERT INTO feed_sources(kind,name,url) VALUES ('rss',?,?) RETURNING *;

-- name: FeedSetEnabled :execrows
UPDATE feed_sources SET enabled=? WHERE id=?;

-- name: FeedRemoveSource :execrows
DELETE FROM feed_sources WHERE id=?;

-- name: FeedExpireSourceCards :execrows
UPDATE proposals
SET status='expired', decided_at=CAST(sqlc.arg(now_ms) AS INTEGER), updated_at=max(updated_at+1, CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE kind='feeds.campus' AND status='pending' AND EXISTS (
    SELECT 1 FROM json_each(coalesce(json_extract(proposals.items,'$.items'), proposals.items)) item
    WHERE json_extract(item.value,'$.target') IN (
        SELECT 'feed_posts/' || p.id FROM feed_posts p WHERE p.source_id=sqlc.arg(source_id)
    )
);

-- name: FeedChecked :exec
UPDATE feed_sources SET checked_at=?, version=?, etag=?, last_modified=?, match_key=?, last_error='' WHERE id=?;

-- name: FeedError :exec
UPDATE feed_sources SET checked_at=?, last_error=? WHERE id=?;

-- name: FeedPost :one
SELECT * FROM feed_posts WHERE id=?;

-- name: FeedSourcePosts :many
SELECT * FROM feed_posts WHERE source_id=? ORDER BY id;

-- name: FeedUpsert :one
INSERT INTO feed_posts(source_id,external_id,company,position,job_type,cohort,degree,ownership,industry,location,
 update_date,deadline,deadline_raw,apply_url,email,announcement_url,notes,title,link,published_at,
 first_seen_at,changed_at,content_hash,state,relevance,reason,updated_at,campus_source)
VALUES (sqlc.arg(source_id), sqlc.arg(external_id), sqlc.arg(company), sqlc.arg(position),
        sqlc.arg(job_type), sqlc.arg(cohort), sqlc.arg(degree), sqlc.arg(ownership),
        sqlc.arg(industry), sqlc.arg(location), sqlc.arg(update_date), sqlc.arg(deadline),
        sqlc.arg(deadline_raw), sqlc.arg(apply_url), sqlc.arg(email), sqlc.arg(announcement_url),
        sqlc.arg(notes), sqlc.arg(title), sqlc.arg(link), sqlc.arg(published_at),
        sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(content_hash), sqlc.arg(state),
        sqlc.arg(relevance), sqlc.arg(reason), sqlc.arg(now_ms), sqlc.narg(campus_source))
ON CONFLICT(source_id,external_id) DO UPDATE SET
 state=CASE WHEN feed_posts.campus_source IS NULL AND feed_posts.state='new' THEN excluded.state ELSE feed_posts.state END,
 campus_source=excluded.campus_source,company=excluded.company,position=excluded.position,job_type=excluded.job_type,cohort=excluded.cohort,degree=excluded.degree,
 ownership=excluded.ownership,industry=excluded.industry,location=excluded.location,update_date=excluded.update_date,
 deadline=excluded.deadline,deadline_raw=excluded.deadline_raw,apply_url=excluded.apply_url,email=excluded.email,
 announcement_url=excluded.announcement_url,notes=excluded.notes,title=excluded.title,link=excluded.link,published_at=excluded.published_at,
 changed_at=max(feed_posts.changed_at+1,excluded.changed_at),content_hash=excluded.content_hash,
 relevance=excluded.relevance, reason=excluded.reason, updated_at=max(feed_posts.updated_at+1,excluded.updated_at)
RETURNING id;

-- name: FeedRefreshPost :exec
UPDATE feed_posts SET relevance=sqlc.arg(relevance), reason=sqlc.arg(reason), updated_at=max(updated_at+1,CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE id=sqlc.arg(id);

-- name: FeedPending :many
SELECT * FROM feed_posts WHERE source_id=? AND state='new' AND relevance='yes' AND card_version < updated_at
ORDER BY update_date DESC,id DESC;

-- name: FeedCardIssued :exec
UPDATE feed_posts SET card_version=updated_at WHERE id=?;

-- name: FeedState :exec
UPDATE feed_posts SET state=sqlc.arg(state),updated_at=max(updated_at+1,CAST(sqlc.arg(now_ms) AS INTEGER)) WHERE id=sqlc.arg(id);

-- name: FeedClearFacets :exec
DELETE FROM feed_facets WHERE post_id=?;

-- name: FeedAddFacet :exec
INSERT OR IGNORE INTO feed_facets(post_id,field,value) VALUES (?,?,?);

-- name: FeedFacets :many
SELECT field,value,count(*) AS count FROM feed_facets GROUP BY field,value ORDER BY field,count DESC,value;

-- name: FeedEnsureSchedule :exec
INSERT INTO schedules(rule,task_kind,params,enabled,created_at,updated_at)
SELECT sqlc.arg(rule),'feeds.check','{}',1,sqlc.arg(created_at),sqlc.arg(now_ms)
WHERE NOT EXISTS (SELECT 1 FROM schedules WHERE task_kind='feeds.check' AND rule=sqlc.arg(rule));

-- name: FeedPosts :many
SELECT p.* FROM feed_posts p WHERE
 (CAST(sqlc.arg(keyword) AS TEXT)='' OR instr(lower(company||' '||position||' '||title||' '||notes),lower(sqlc.arg(keyword)))>0)
 AND (CAST(sqlc.arg(source_id) AS INTEGER)=0 OR p.source_id=sqlc.arg(source_id))
 AND ((CAST(sqlc.arg(state) AS TEXT)='' AND state<>'dismissed') OR state=sqlc.arg(state))
 AND (CAST(sqlc.arg(only_relevant) AS INTEGER)=0 OR relevance='yes')
 AND (CAST(sqlc.arg(date_from) AS TEXT)='' OR update_date>=sqlc.arg(date_from))
 AND (CAST(sqlc.arg(date_to) AS TEXT)='' OR update_date<=sqlc.arg(date_to))
 AND NOT EXISTS (
   SELECT 1 FROM json_each(CAST(sqlc.arg(filters) AS TEXT)) choice
   WHERE NOT EXISTS (SELECT 1 FROM feed_facets f WHERE f.post_id=p.id AND f.field=choice.key AND f.value=choice.value)
 )
ORDER BY update_date DESC,published_at DESC,id DESC LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset);

-- name: FeedActionsDone :exec
UPDATE feed_posts SET actions_done=? WHERE id=?;
