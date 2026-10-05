-- 网申用的项目经历（2026-10-05）：profile_records 多一种 kind。
-- SQLite 改不了 CHECK，只能重建表。这张表是文件的索引（每次 sync 全量重写），没有别的表指向它
CREATE TABLE profile_records_new (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('education','employment','certificate','language','award','project')),
  payload     TEXT NOT NULL,
  start_at    TEXT,
  end_at      TEXT,
  expires_at  TEXT,                          -- 过期即禁止进简历与表单
  is_current  INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER,
  verified_at TEXT
);
INSERT INTO profile_records_new SELECT id, kind, payload, start_at, end_at, expires_at, is_current, sort_order, verified_at FROM profile_records;
DROP TABLE profile_records;
ALTER TABLE profile_records_new RENAME TO profile_records;
CREATE INDEX idx_profile_records_kind ON profile_records(kind, sort_order);
