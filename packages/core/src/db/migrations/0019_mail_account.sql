-- 邮箱账号（DESIGN §7.3 / plan S2.1）。
--
-- 在这之前扫信只有命令行一条路，而且每次都要手打 --host：账号本身
-- 没有任何地方记着。于是「定期扫一下收件箱」这件事实际上做不到。
--
-- **这张表里没有密码，将来也不会有。** 密码只进系统钥匙串
-- （service=assit-interview，account=邮箱地址）。理由不是洁癖：
-- data/ 会被备份、会被同步到云盘、会在你打包日志发给别人排查时一起出去。
-- 没有钥匙串就拒绝保存，不退化成明文 —— 见 util/keychain.ts。
CREATE TABLE mail_accounts (
  user        TEXT PRIMARY KEY,          -- 邮箱地址，同时是钥匙串里的 account
  host        TEXT NOT NULL,             -- imap.qq.com 这类
  port        INTEGER NOT NULL DEFAULT 993,
  secure      INTEGER NOT NULL DEFAULT 1 CHECK (secure IN (0,1)),
  mailbox     TEXT NOT NULL DEFAULT 'INBOX',
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),

  -- 账号级游标。下次从这里往后看，不用每次都重扫七天。
  -- 扫失败时**不推进** —— 推进了就等于把那一段时间的信悄悄跳过去了。
  last_scan_at TEXT,
  last_uid     INTEGER,
  -- 最后一次扫描的结果，给设置页显示「上次怎么样」。
  -- 只存计数和一句错误，不存任何邮件内容。
  last_error   TEXT,
  last_seen     INTEGER NOT NULL DEFAULT 0,
  last_written  INTEGER NOT NULL DEFAULT 0,

  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
