-- 备战包（plan S2.3）：为某次投递的某一场面试，把「当时材料」拍成一个不可变 revision。
--
-- 冻结物是一份内容寻址 artifact（prep_pack.json）；这张表只存指针和水位。
-- 不存「当前准备度」这类会变的东西 —— 那是读的时候算的，存一份就有两份真相。
CREATE TABLE prep_packs (
  id                  TEXT PRIMARY KEY,
  application_id      TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  -- 为哪一场准备。可空：还没排期就先备着也合法
  schedule_id         TEXT REFERENCES interview_schedules(id) ON DELETE SET NULL,
  -- 同一次投递下第几版。改了主张再生成就是下一版，旧版一个字节不动
  revision            INTEGER NOT NULL,
  artifact_sha256     TEXT NOT NULL,
  -- 三个指针，都是当时已经冻住的东西，这里只是让 JOIN 少一跳
  jd_sha256           TEXT NOT NULL,
  resume_version_id   TEXT REFERENCES resume_versions(id),
  score_id            TEXT REFERENCES job_scores(id),
  -- 两个水位：生成时 claim_events / claim_readiness_events 的最大 id。
  -- 之后新增的事件就是「生成之后发生的事」—— 和 resume_versions.claim_event_watermark 同一个理由：
  -- 比 id 不比时间戳，秒级精度会让「生成完立刻改一条」比不出来
  claim_event_watermark     INTEGER NOT NULL,
  readiness_event_watermark INTEGER NOT NULL,
  -- 你自己的备注（「重点看分布式锁那段」）。**不是冻结物**，可改，和上面分开存的意义就在这
  note                TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (application_id, revision)
);
CREATE INDEX idx_prep_app ON prep_packs(application_id, revision DESC);

-- 用哪一版备战包开的模拟。复盘时「我练的是不是当时那份材料」要能回答
ALTER TABLE interview_sessions ADD COLUMN prep_pack_id TEXT REFERENCES prep_packs(id) ON DELETE SET NULL;
