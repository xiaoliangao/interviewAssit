-- 从整个知识库出题（DESIGN §9.7，2026-10-07）。
--
-- 以前只从 wiki/ 下的页面出题，questions.kb_page 存页面标识。现在资料里的问句标题、力扣题目链接也是题源
-- （用户的笔记里 raw/ 有一千八百多个问句标题，wiki/ 里只有一百道），题要能指回任何一份笔记：kb_file 存相对知识库根的路径。
ALTER TABLE questions ADD COLUMN kb_file TEXT;
UPDATE questions SET kb_file = 'wiki/' || kb_page || '.md' WHERE kb_page IS NOT NULL;
CREATE INDEX idx_questions_kb_file ON questions(kb_file);

-- 每份笔记出题用的信息：标题、自动认的主题。可重建的索引（同 kb_pages）：按文件 hash 和解析版本增量重算，
-- 整张表删掉也能从文件重建。主题的人工改正不在这里，在 App 配置里（drill/sources.ts），按读的时候套
CREATE TABLE kb_notes (
  file    TEXT PRIMARY KEY,               -- 相对知识库根
  sha256  TEXT NOT NULL,
  ver     INTEGER NOT NULL,               -- 解析规则的版本，改了规则整份重算
  title   TEXT NOT NULL,
  topic   TEXT,                           -- 提纲里的一块；认不出是 NULL
  algo    INTEGER NOT NULL DEFAULT 0,
  chars   INTEGER NOT NULL
);

-- 笔记里已经写成题的地方（不经模型认出来的）：问句标题、`> **面试**：` 标记、问答对、`问::答` 卡片、力扣题目链接。
-- 只是候选：挑进今日一组、或者在「题源」里收下时才写进 questions
CREATE TABLE kb_cards (
  id        TEXT PRIMARY KEY,               -- 文件:行号:第几道
  file      TEXT NOT NULL REFERENCES kb_notes(file) ON DELETE CASCADE,
  line      INTEGER NOT NULL,
  seq       INTEGER NOT NULL,
  via       TEXT NOT NULL CHECK (via IN ('marker','heading','qa','card','leetcode')),
  question  TEXT NOT NULL,
  norm      TEXT NOT NULL,                  -- 去空白标点的题面，和题库去重同一种认法
  answer    TEXT,                           -- 题后面那一段原文（问句标题底下那一节）；没有是 NULL
  url       TEXT,
  section   TEXT                            -- 出自哪一节：「上级标题 › 上级标题」
);
CREATE INDEX idx_kb_cards_file ON kb_cards(file);
CREATE INDEX idx_kb_cards_norm ON kb_cards(norm);
