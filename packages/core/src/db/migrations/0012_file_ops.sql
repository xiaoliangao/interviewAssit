-- 事实文件的提交日志（code-review R08）。
--
-- 缺陷：`setClaimField` 在 DB 事务的回调里 `writeFileSync`。
-- 「在同一个回调里」不等于「在同一个事务里」——
--   * 外层事务回滚时，数据库回到旧值，而 JSON 文件已经是新值；
--   * 直接覆盖写还有一个中途失败就把文件截断的窗口。
-- 复现只要三行：在一个外层事务里调 setClaimField，然后抛错。
--
-- 这里定死一条协议：**唯一的提交决议在 DB 事务提交的那一刻产生。**
--
--   1. 准备：新内容先写进同目录的临时文件并 fsync（还没有人能看见它）
--   2. 提交：一个 DB 事务里同时写「业务改动」和这一行 prepared 记录
--   3. 发布：rename 覆盖目标文件、fsync 目录、把这一行标成 completed
--
-- 崩在任何一步都能收敛，靠的是 before/after 两个 hash：
--   * 文件还等于 before → 重做发布（提交已经产生，补完它）
--   * 文件已经等于 after → 只补 completed 标记
--   * 两个都不等于 → 有人在外面手改过，**保留冲突并停手**，不覆盖
CREATE TABLE file_ops (
  op_id       TEXT PRIMARY KEY,
  file        TEXT NOT NULL,
  -- 改之前 / 之后的内容 hash。恢复时靠它们判断走到哪一步了
  before_sha  TEXT,
  after_sha   TEXT NOT NULL,
  -- 同目录的临时文件，发布时 rename 它
  staged_path TEXT NOT NULL,
  -- prepared | completed | conflict
  status      TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','completed','conflict')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at  TEXT
);

CREATE INDEX idx_file_ops_open ON file_ops(status, created_at);
