-- +goose NO TRANSACTION
-- 第 7 步「setup」（主持人 11-30 写）：
-- 1. 要点加短标题 title；参与程度加「了解」（aware：懂但没亲手做，生成简历时不能写成自己做的）。
-- 2. 要点出处加「贴的文字」（paste）和「对话里说的」（chat）。
-- 3. 建档草稿 imports：导入旧简历、贴文字、访谈的结果先放这里「待确认」，你确认后才写进经历库和登记库。
-- SQLite 改不了 CHECK，只能按官方的 12 步重建表；写连接只有一个，关外键对整段有效。

-- +goose Up
PRAGMA foreign_keys = OFF;

BEGIN;

CREATE TABLE claims_new (                               -- 经历要点，唯一真源
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                            -- E01
  experience_id INTEGER NOT NULL REFERENCES experiences(id),
  title TEXT,                                           -- 列表里的短标题（模型起的名字，不进简历正文）
  text TEXT NOT NULL,
  involvement TEXT CHECK (involvement IN ('lead','member','aware')),
  has_metric INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','rejected')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO claims_new (id, code, experience_id, text, involvement, has_metric, status, created_at, updated_at) SELECT id, code, experience_id, text, involvement, has_metric, status, created_at, updated_at FROM claims;
DROP TABLE claims;
ALTER TABLE claims_new RENAME TO claims;
CREATE INDEX claims_experience ON claims(experience_id);

CREATE TABLE claim_sources_new (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('resume','paste','chat','github','upload','mock','interview','manual')),
  ref TEXT NOT NULL,                                    -- import:12、文件和行、提交哈希、面试编号
  excerpt TEXT,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO claim_sources_new SELECT id, claim_id, kind, ref, excerpt, created_at FROM claim_sources;
DROP TABLE claim_sources;
ALTER TABLE claim_sources_new RENAME TO claim_sources;
CREATE INDEX claim_sources_claim ON claim_sources(claim_id);

CREATE TABLE imports (                                  -- 建档草稿：一份旧简历、一段贴的文字或一次访谈
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('resume','paste','chat')),
  title TEXT NOT NULL,                                  -- 文件名；贴的文字和访谈是生成的标题
  text_path TEXT,                                       -- 数据目录 imports/ 下抽出来的原文（只在本机）；访谈为空
  attachment_id INTEGER REFERENCES attachments(id),     -- 导入的原文件存进附件库
  conversation_id INTEGER REFERENCES conversations(id), -- 访谈所在的对话
  draft TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(draft)), -- profile.Draft，含登记候选的值，只在本机
  status TEXT NOT NULL CHECK (status IN ('reading','draft','confirmed','discarded','failed')),
  error TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX imports_attachment ON imports(attachment_id);
CREATE INDEX imports_conversation ON imports(conversation_id);
CREATE INDEX imports_status ON imports(status, updated_at);

COMMIT;

PRAGMA foreign_keys = ON;
