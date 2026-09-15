-- 投递管线：授权记录与待投队列（plan S1.3）

-- ── 授权记录 ──────────────────────────────────────────────────────────────
--
-- `applications.confirmed_by_user` 上有 `CHECK (confirmed_by_user = 1)`。
-- 那条 CHECK 挡住的是「写一条没人确认过的投递」，但它的副作用是这一列恒为 1 ——
-- 于是它作为「这次投递真的有人批准过」的证据，价值是零：一个自动跑的循环
-- 写出来的行，这一列也是 1。
--
-- 所以授权要单独记，而且要记下能回答问题的东西：
--   谁批的、在哪批的、批的是哪个挂牌、当时采用的材料是什么、什么时候、
--   以及这一次操作的 ID。
--
-- 「一次操作 ID」不是为了支持批量 —— 恰恰相反。applications.approval_id 上
-- 有唯一索引，所以一条授权最多对应一次投递。要做无人值守批量投递的人会
-- 直接撞上这个约束，而不是悄悄写进去五十行。
CREATE TABLE application_approvals (
  id                TEXT PRIMARY KEY,
  -- 批准主体：人在哪个壳上做的这个动作（desktop / cli），以及具体是什么手势
  actor             TEXT NOT NULL,
  gesture           TEXT NOT NULL,
  target_posting_id TEXT NOT NULL REFERENCES postings(id) ON DELETE CASCADE,
  -- 当时采用的材料。字节的 hash，不是文件路径 —— 路径会变，字节不会
  resume_sha256     TEXT,
  jd_sha256         TEXT,
  greeting_sha256   TEXT,
  resume_version_id TEXT REFERENCES resume_versions(id),
  approved_at       TEXT NOT NULL DEFAULT (datetime('now')),
  note              TEXT
);
CREATE INDEX idx_approvals_posting ON application_approvals(target_posting_id, approved_at);

ALTER TABLE applications ADD COLUMN approval_id TEXT REFERENCES application_approvals(id);

-- 一条授权最多换一次投递。这一条把「不做无人值守批量投递」从一句承诺
-- 变成数据库层面拦得住的东西。
CREATE UNIQUE INDEX idx_applications_approval ON applications(approval_id)
  WHERE approval_id IS NOT NULL;

-- ── 待投队列 ──────────────────────────────────────────────────────────────
--
-- 「从候选到 offer 每一步可回看」里的第一步。在这之前，「我打算投这个」
-- 这件事只存在于你脑子里和二十个浏览器标签页里，而岗位池按分数排序，
-- 昨天看好的那个今天可能已经沉到第三屏。
CREATE TABLE job_queue (
  job_id    TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  note      TEXT,
  queued_at TEXT NOT NULL DEFAULT (datetime('now'))
);
