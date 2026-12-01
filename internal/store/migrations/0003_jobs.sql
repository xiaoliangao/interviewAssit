-- 第 8 步「scrape + rank」（主持人 11-30 写）：
-- 1. jobs 加：怎么进来的（source、source_ref）、只有摘要还是完整详情（detail）、网申截止（deadline）、
--    最近一次过期检查的结果（check_state，打不开只算暂时取不到，不改 status）、你最近一次动它的时间
--    （touched_at，30 天归档按它）、岗位方向（category，「投过没有」按公司 + 方向 + 时间窗）、
--    页面上直接读到的结构化字段（page_fields，J 写；jd_fields 只由 R 写合并结果）。
-- 2. companies 加校招官网（careers_url）。
-- 3. web_citations：读网页时存下的原文摘录，界面按编号显示，不回到助手。
-- 只加列和表，不用重建。

-- +goose Up
ALTER TABLE jobs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('collect','search','csv','manual','browser'));
ALTER TABLE jobs ADD COLUMN source_ref TEXT;             -- CSV 文件名、搜到的网页链接、采集任务编号
ALTER TABLE jobs ADD COLUMN detail TEXT NOT NULL DEFAULT 'full' CHECK (detail IN ('full','summary'));
ALTER TABLE jobs ADD COLUMN deadline INTEGER;           -- 网申截止（毫秒）
ALTER TABLE jobs ADD COLUMN check_state TEXT CHECK (check_state IN ('ok','deadline','closed','unreachable'));
ALTER TABLE jobs ADD COLUMN touched_at INTEGER;         -- 你最近一次打开、收藏、备注、投递
ALTER TABLE jobs ADD COLUMN category TEXT;              -- 岗位方向：后端开发、算法……（归一后的）
-- 页面上本来就有结构的字段（Posting.Fields），J 写；jd_fields 是 R 合并解析后的结果，R 写。
-- J 在 JD 正文或 page_fields 变了时把 jd_fields 置空（等 R 重新解析），没变就两列都不动。
ALTER TABLE jobs ADD COLUMN page_fields TEXT CHECK (page_fields IS NULL OR json_valid(page_fields));
CREATE INDEX jobs_company_category ON jobs(company_id, category);
CREATE INDEX jobs_deadline ON jobs(deadline) WHERE deadline IS NOT NULL;

ALTER TABLE companies ADD COLUMN careers_url TEXT;

CREATE TABLE web_citations (                            -- 读网页时存下的原文摘录，只给界面看
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT,
  excerpt TEXT NOT NULL,
  conversation_id INTEGER REFERENCES conversations(id),
  task_id INTEGER REFERENCES tasks(id),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX web_citations_conversation ON web_citations(conversation_id);
CREATE INDEX web_citations_task ON web_citations(task_id);
