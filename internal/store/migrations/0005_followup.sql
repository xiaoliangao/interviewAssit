-- 第 10、11 步「outcome」「interview」（主持人 11-30 写）：只加列和索引，不重建表。
-- 1. messages：收信去重键、邮箱账号、发件人、主题、标记（noreply、网申系统代发、自动回复……）、识别和通知时间。
-- 2. interviews：模拟面试的方式（文字 / 语音）、设置和覆盖情况、结束时间。
-- 3. mianjing：个人面经（你导入的录音转写或手写，已去掉面试官姓名）挂到投递下；公开面经仍只存链接和一句摘要。
-- 4. questions：模拟里答弱的时间。
-- 5. agenda_items：提醒发出的时间（提醒只发一次）。

-- +goose Up
ALTER TABLE messages ADD COLUMN source_key TEXT;        -- 邮件：账号:文件夹:UIDVALIDITY:UID；BOSS：会话键:消息编号
ALTER TABLE messages ADD COLUMN account_id INTEGER REFERENCES mail_accounts(id);
ALTER TABLE messages ADD COLUMN sender TEXT;            -- 发件地址或 BOSS 上对方的称呼；只在本机
ALTER TABLE messages ADD COLUMN subject TEXT;
ALTER TABLE messages ADD COLUMN flags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(flags));  -- noreply、ats、auto_reply、greeting_receipt、contact_request……
ALTER TABLE messages ADD COLUMN signal_at INTEGER;      -- 识别过（不管识别出什么）
ALTER TABLE messages ADD COLUMN notified_at INTEGER;    -- 已发过「HR 回复」通知
CREATE UNIQUE INDEX messages_source ON messages(source_key) WHERE source_key IS NOT NULL;
CREATE INDEX messages_unsignaled ON messages(signal_at) WHERE signal_at IS NULL;
CREATE INDEX messages_account ON messages(account_id);

ALTER TABLE interviews ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('text','voice'));  -- 只有模拟面试填
ALTER TABLE interviews ADD COLUMN meta TEXT CHECK (meta IS NULL OR json_valid(meta));          -- 模拟：时长和花费上限、追问上限、问题池、问到的经历；真实：形式、地点
ALTER TABLE interviews ADD COLUMN ended_at INTEGER;
CREATE INDEX interviews_scheduled ON interviews(scheduled_at);

ALTER TABLE mianjing ADD COLUMN origin TEXT NOT NULL DEFAULT 'public' CHECK (origin IN ('public','personal'));  -- personal 的 url 写 personal:<编号>
ALTER TABLE mianjing ADD COLUMN application_id INTEGER REFERENCES applications(id);
ALTER TABLE mianjing ADD COLUMN body TEXT;              -- 只有个人面经存正文；公开面经不存原文
CREATE INDEX mianjing_application ON mianjing(application_id);

ALTER TABLE questions ADD COLUMN weak_at INTEGER;       -- 模拟里答弱的最近一次

ALTER TABLE agenda_items ADD COLUMN reminded_at INTEGER;
