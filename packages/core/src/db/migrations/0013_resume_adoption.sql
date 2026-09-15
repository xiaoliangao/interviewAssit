-- 简历采用与版本冻结（plan S1.2）
--
-- 在这之前，「生成简历」产出的每一版都是平的：没有哪一版是「我决定要投的那一版」。
-- 后果是记录投递时你得再去文件夹里翻一遍 PDF，而那个文件夹里躺着七八份长得
-- 差不多的 resume-xxx.pdf —— 挑错一份不会有任何提示。
--
-- 采用（adopt）是一个明确的人工动作，它把一版简历钉死成「这就是我要发出去的」。
-- 它不改任何内容，只是给已经生成好的那一版盖个章。

ALTER TABLE resume_versions ADD COLUMN job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL;

-- 采用时间。NULL = 还是草稿。
-- 用时间戳而不是布尔值：一个岗位可以先后采用过几版（改了事实重新生成），
-- 「当前采用的是哪一版」= 该岗位下 adopted_at 最新的那一版。
ALTER TABLE resume_versions ADD COLUMN adopted_at TEXT;

-- draft（待确认的主张也进，带占位符）还是 final。
-- 存下来是因为它决定这一版能不能投：带着【待补】的草稿不该被采用。
ALTER TABLE resume_versions ADD COLUMN mode TEXT;

ALTER TABLE resume_versions ADD COLUMN template TEXT;

-- 生成时的事实库版本。判断「这一版是不是已经过期」要用它做粗筛。
ALTER TABLE resume_versions ADD COLUMN profile_version TEXT;

CREATE INDEX idx_resume_versions_job ON resume_versions(job_id, created_at);
CREATE INDEX idx_resume_versions_adopted ON resume_versions(job_id, adopted_at);

-- 投递指回它用的那一版。
--
-- applications.resume_sha256 已经冻住了 PDF 的字节，但光有字节回答不了
-- 「简历里这一句是从哪条主张来的」。指回版本才能走到 resume_bullets，
-- 那里存着每条 bullet 的实际文案和它的 claim_id。
ALTER TABLE applications ADD COLUMN resume_version_id TEXT REFERENCES resume_versions(id);
