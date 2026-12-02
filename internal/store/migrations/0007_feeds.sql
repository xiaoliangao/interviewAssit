-- +goose Up
CREATE TABLE feed_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('chickener','rss')),
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    checked_at INTEGER NOT NULL DEFAULT 0,
    version TEXT NOT NULL DEFAULT '',
    etag TEXT NOT NULL DEFAULT '',
    last_modified TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    match_key TEXT NOT NULL DEFAULT ''
);

CREATE TABLE feed_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    company TEXT NOT NULL, position TEXT NOT NULL,
    job_type TEXT NOT NULL, cohort TEXT NOT NULL, degree TEXT NOT NULL,
    ownership TEXT NOT NULL, industry TEXT NOT NULL, location TEXT NOT NULL,
    update_date TEXT NOT NULL, deadline TEXT NOT NULL, deadline_raw TEXT NOT NULL,
    apply_url TEXT NOT NULL, email TEXT NOT NULL, announcement_url TEXT NOT NULL,
    notes TEXT NOT NULL, title TEXT NOT NULL, link TEXT NOT NULL, published_at INTEGER NOT NULL,
    first_seen_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, content_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('new','seen','handled','dismissed')),
    relevance TEXT NOT NULL CHECK(relevance IN ('yes','no','unknown')), reason TEXT NOT NULL,
    updated_at INTEGER NOT NULL, card_version INTEGER NOT NULL DEFAULT 0,
    actions_done INTEGER NOT NULL DEFAULT 0,
    UNIQUE(source_id,external_id)
);
CREATE INDEX feed_post_date ON feed_posts(update_date DESC,published_at DESC,id DESC);
CREATE TABLE feed_facets (
    post_id INTEGER NOT NULL REFERENCES feed_posts(id) ON DELETE CASCADE,
    field TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(post_id,field,value)
);
CREATE INDEX feed_facet_values ON feed_facets(field,value,post_id);
-- +goose Down
DROP TABLE feed_facets;
DROP TABLE feed_posts;
DROP TABLE feed_sources;
