-- +goose NO TRANSACTION
-- 第 9 步「apply」（主持人 11-30 写）：
-- 1. 快照加一种 greeting：BOSS 打招呼时发出的招呼语和简历图（APP-40「发出的图片进快照」）。
-- 2. narratives：网申表单里的叙事字段（自我评价、项目描述……）。模型起草、过闸门，你看过才填；
--    填表时只按编号取，模型拿不到也不回传原文。
-- SQLite 改不了 CHECK，snapshots 按官方的 12 步重建；写连接只有一个，关外键对整段有效。

-- +goose Up
PRAGMA foreign_keys = OFF;

BEGIN;

CREATE TABLE snapshots_new (
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  kind TEXT NOT NULL CHECK (kind IN ('resume','jd','form','greeting')),
  origin TEXT NOT NULL DEFAULT 'generated' CHECK (origin IN ('generated','uploaded','platform')),  -- uploaded：你拖进来的 PDF；platform：BOSS 在线简历
  version INTEGER NOT NULL DEFAULT 1,                   -- 改过简历重投、HR 要了新版时加一版
  sha256 TEXT NOT NULL, path TEXT NOT NULL,           -- 原文件只在本机
  text_path TEXT,                                       -- 抽出并脱敏后的文字，交给模型的只有这份
  source_path TEXT,                                     -- App 排的简历：当时的 .typ，和 PDF 一样只读
  template_version TEXT,                                -- App 排的简历：模板和版本，如 twocol@1
  engine_version TEXT,                                  -- 排版程序和版本，如 typst-0.15.1
  created_at INTEGER NOT NULL,
  UNIQUE (application_id, kind, version)
) STRICT;
INSERT INTO snapshots_new SELECT id, application_id, kind, origin, version, sha256, path, text_path,
  source_path, template_version, engine_version, created_at FROM snapshots;
DROP TABLE snapshots;
ALTER TABLE snapshots_new RENAME TO snapshots;

CREATE TABLE narratives (                               -- 网申的叙事字段：起草、过闸门、你看过才填
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  label TEXT NOT NULL,                                  -- 表单上的字段名
  text TEXT NOT NULL,
  claims TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(claims)),     -- 引用的要点编号
  findings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(findings)), -- 闸门标出的地方和你的放行
  status TEXT NOT NULL CHECK (status IN ('draft','approved','rejected')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX narratives_application ON narratives(application_id);

COMMIT;

PRAGMA foreign_keys = ON;
