-- App 内维护的知识库 + 每日练习（DESIGN §9.7，2026-10-04）。
--
-- 知识库的真源是 <数据目录>/kb/ 下的文件（raw/ 原件、wiki/ 页面、RULES.md、index.md、log.md）。
-- 下面两张 kb_* 表只是索引：删掉之后从文件重建得回来（同 §11.4 事实库）。
-- 提案和每日一组不一样 —— 它们只存在库里，丢了就真没了。

-- 上传的原件。写进 raw/ 就不再改，同内容按 sha256 只存一份
CREATE TABLE kb_raw (
  id           TEXT PRIMARY KEY,
  -- 相对 kb/ 的路径（raw/2026-10-04-网络笔记.md）。不存绝对路径：数据目录会搬
  file         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  sha256       TEXT NOT NULL UNIQUE,
  bytes        INTEGER NOT NULL,
  -- 默认 private：我们无从知道一份上传的资料能不能外传。可以由人改成 public（或 nda）
  visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','nda')),
  added_at     TEXT NOT NULL DEFAULT (datetime('now')),
  -- 最近一次有提案被写进 wiki 的时间。NULL = 还没整理
  ingested_at  TEXT
);

-- wiki/ 页面的索引。frontmatter 是真源
CREATE TABLE kb_pages (
  slug         TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  category     TEXT,
  summary      TEXT,
  visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','nda')),
  -- JSON 数组：出处原件（相对 kb/ 的路径）
  sources      TEXT NOT NULL DEFAULT '[]',
  -- JSON 数组：出链的 slug。反链按它算
  links        TEXT NOT NULL DEFAULT '[]',
  sha256       TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- 模型的整理提案。**提案不是改动**：人逐页勾过，apply 才写文件。
-- 顶层就不合 schema 的输出不进这张表 —— 那种东西没有可以给人看的内容
CREATE TABLE kb_proposals (
  id           TEXT PRIMARY KEY,
  raw_id       TEXT REFERENCES kb_raw(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','discarded')),
  provider     TEXT,
  model        TEXT,
  visibility   TEXT NOT NULL,
  summary      TEXT,
  -- JSON：校验通过的动作（含提案时页面的 hash，apply 前比对）
  ops          TEXT NOT NULL,
  -- JSON：校验丢掉的动作和原因。说出来，别让人以为模型只产出了这么几条
  dropped      TEXT NOT NULL DEFAULT '[]',
  -- JSON：人勾了哪几页
  applied      TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at   TEXT
);
CREATE INDEX idx_kb_proposals_raw ON kb_proposals(raw_id, created_at DESC);

-- 这道题出自知识库的哪一页。不加外键：kb_pages 是可重建的索引，
-- 页面被人在外面删掉之后，题照样是题（来源文字还在 source_ref 里）
ALTER TABLE questions ADD COLUMN kb_page TEXT;
CREATE INDEX idx_questions_kb_page ON questions(kb_page);

-- 每日一组。第一次打开当天生成，之后同一天打开是同一组 ——
-- 每次打开都重新组卷，做到一半的那一组就会在你眼前换掉
CREATE TABLE daily_sets (
  day               TEXT PRIMARY KEY,           -- todayLocal()
  concept_target    INTEGER NOT NULL,
  algorithm_target  INTEGER NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  -- 模型的当日小结（JSON）。人看过点了「存下」才有；它不改任何排期
  digest            TEXT,
  digest_provider   TEXT,
  digested_at       TEXT
);

CREATE TABLE daily_set_items (
  day          TEXT NOT NULL REFERENCES daily_sets(day) ON DELETE CASCADE,
  question_id  TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  -- due（到期）| weak（上次没答上）| fresh（没练过）| kb_new（今天从知识库新出的）
  reason       TEXT NOT NULL,
  PRIMARY KEY (day, question_id)
);
