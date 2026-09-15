-- 简历初筛：这一版简历投这个岗，第一印象几分。
--
-- 和 job_scores 是两件事，不要混：
--   job_scores  回答「我该不该投」——  输入是 JD × 我的 rubric 参数，确定性
--   resume_screens 回答「他们会不会给我面试机会」—— 输入是这一版简历 × 这份 JD
--
-- 后者带判断，所以它的分数永远是「模型模拟的初筛印象」，不是事实。
-- 它不进岗位池排序（那是前者的事），也永远不回写主张账本 ——
-- 一个模型的印象不该改变一条经历的责任等级，只有真实面试的结果能。

CREATE TABLE resume_screens (
  id                TEXT PRIMARY KEY,
  resume_version_id TEXT NOT NULL REFERENCES resume_versions(id) ON DELETE CASCADE,
  jd_sha256         TEXT NOT NULL,
  -- 参与这次初筛的每一样东西的指纹。和 job_scores 同一条规矩（R02）：
  -- 换了简历、换了 JD、换了算法，就是另一次初筛，不是同一次的新值
  input_sha256      TEXT NOT NULL,
  score             INTEGER NOT NULL,
  trace_json        TEXT NOT NULL,
  model             TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 只追加不覆盖（同 R03）：已经投出去的那次投递背后的初筛结论要留得住。
-- 所以这里不是 (version, jd) 的唯一索引，而是 (version, jd, 指纹)。
CREATE UNIQUE INDEX idx_resume_screens_input
  ON resume_screens(resume_version_id, jd_sha256, input_sha256);
CREATE INDEX idx_resume_screens_version
  ON resume_screens(resume_version_id, created_at);
