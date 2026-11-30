-- +goose Up
-- 外键、WAL、busy_timeout 在连接参数里开，迁移文件里的 PRAGMA 不生效：
-- file:app.db?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=secure_delete(1)
-- 读写分成两个 *sql.DB：
--   写池：SetMaxOpenConns(1)，DSN 再加 _txlock=immediate（开事务就拿写锁，不在先读后写时撞上 SQLITE_BUSY）
--   读池：多个连接，DSN 再加 _pragma=query_only(1)
-- 事务里的查询只用这个事务自己的 tx，不从池里另取连接（写池只有一个连接，另取就会自锁）
-- secure_delete：删掉的内容用零覆盖，不留在数据库文件里
-- 每个外键列都有索引；迁移测试用 pragma_foreign_key_list 对照 pragma_index_list 检查
-- 时间一律存 Unix 毫秒（INTEGER）；JSON 存 TEXT 并检查 json_valid

-- 资料
CREATE TABLE targets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,                                   -- 后端开发
  job_type TEXT NOT NULL CHECK (job_type IN ('campus','intern','social')),
  prefs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(prefs)),
  archived_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE experiences (                              -- 一段经历：实习、项目、竞赛、教育
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('work','project','award','education')),
  title TEXT NOT NULL, org TEXT, period TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE claims (                                   -- 经历要点，唯一真源
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                            -- E01
  experience_id INTEGER NOT NULL REFERENCES experiences(id),
  text TEXT NOT NULL,
  involvement TEXT CHECK (involvement IN ('lead','member')),
  has_metric INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','rejected')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE claim_sources (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('resume','github','upload','mock','interview','manual')),
  ref TEXT NOT NULL,                                    -- 文件和行、提交哈希、面试编号
  excerpt TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE registry_fields (                          -- 登记字段，永不发给模型
  key TEXT PRIMARY KEY,                                 -- name, phone, id_number …
  value BLOB NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL, title TEXT NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE resume_versions (
  id INTEGER PRIMARY KEY,
  target_id INTEGER NOT NULL REFERENCES targets(id),
  parent_id INTEGER REFERENCES resume_versions(id),    -- 母版为空
  kind TEXT NOT NULL CHECK (kind IN ('master','tailored')),
  job_id INTEGER REFERENCES jobs(id),
  title TEXT NOT NULL,
  content TEXT NOT NULL CHECK (json_valid(content)),   -- 用了哪些要点、顺序、改写后的文字
  page_target INTEGER NOT NULL DEFAULT 1,
  template TEXT NOT NULL DEFAULT 'classic' CHECK (template IN ('twocol','modern','classic','timeline')),  -- 双栏 / 现代 / 经典 / 时序；定制版默认跟母版
  density INTEGER CHECK (density BETWEEN 0 AND 2),     -- 最近一次排版收到第几档，没排过为空
  frozen_at INTEGER,                                    -- 投出去即冻结
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX resume_versions_target ON resume_versions(target_id);
CREATE INDEX resume_versions_parent ON resume_versions(parent_id);
CREATE INDEX resume_versions_job ON resume_versions(job_id);

-- 岗位
CREATE TABLE companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  ats TEXT,
  rules TEXT CHECK (rules IS NULL OR json_valid(rules)),      -- 校招志愿规则
  referral TEXT CHECK (referral IS NULL OR json_valid(referral)),
  aliases TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases)),   -- 子公司、品牌名
  starred_at INTEGER,                                   -- 收藏（心仪目标）
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL, external_id TEXT NOT NULL, url TEXT,  -- 手动录入：platform='manual'，可以没有链接
  company_id INTEGER NOT NULL REFERENCES companies(id),
  title TEXT NOT NULL, city TEXT,
  job_type TEXT CHECK (job_type IN ('campus','intern','social')),
  jd_text TEXT,
  jd_fields TEXT CHECK (jd_fields IS NULL OR json_valid(jd_fields)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','archived','expired')),
  starred_at INTEGER,                                   -- 收藏的不自动归档
  dedupe_key TEXT NOT NULL,                             -- 公司 + 标题 + 城市
  fetched_at INTEGER NOT NULL, checked_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (platform, external_id)
) STRICT;
CREATE INDEX jobs_company ON jobs(company_id);
CREATE INDEX jobs_dedupe ON jobs(dedupe_key);
CREATE INDEX jobs_status ON jobs(status, fetched_at);
CREATE INDEX jobs_starred ON jobs(starred_at) WHERE starred_at IS NOT NULL;
CREATE VIRTUAL TABLE jobs_fts USING fts5(title, jd_text, content='jobs', content_rowid='id', tokenize='trigram');
-- 1–2 个字的词用 LIKE。外部内容表要自己同步：改动时先用旧值从索引删掉，再插入新值
-- +goose StatementBegin
CREATE TRIGGER jobs_fts_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_fts(rowid, title, jd_text) VALUES (new.id, new.title, new.jd_text);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER jobs_fts_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, jd_text) VALUES ('delete', old.id, old.title, old.jd_text);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER jobs_fts_au AFTER UPDATE OF title, jd_text ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, jd_text) VALUES ('delete', old.id, old.title, old.jd_text);
  INSERT INTO jobs_fts(rowid, title, jd_text) VALUES (new.id, new.title, new.jd_text);
END;
-- +goose StatementEnd

CREATE TABLE job_scores (                               -- 只追加
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  target_id INTEGER NOT NULL REFERENCES targets(id),
  resume_score INTEGER, target_score INTEGER,           -- 空表示未知
  detail TEXT NOT NULL CHECK (json_valid(detail)),      -- 各维度、未知项、引用的要点编号
  model TEXT NOT NULL, prompt_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX job_scores_target ON job_scores(target_id);
CREATE INDEX job_scores_latest ON job_scores(job_id, target_id, created_at DESC);

-- 投递
CREATE TABLE applications (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  target_id INTEGER NOT NULL REFERENCES targets(id),
  resume_version_id INTEGER REFERENCES resume_versions(id),
  channel TEXT NOT NULL,                                -- boss、官网、内推、宣讲会、手动……
  status TEXT NOT NULL CHECK (status IN ('draft','greeted','applied','assessment','interviewing',
                                         'intent','offer','accepted','declined','rejected','closed')),
  applied_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (job_id, target_id)
) STRICT;
CREATE INDEX applications_resume_version ON applications(resume_version_id);
CREATE INDEX applications_target ON applications(target_id, status);

CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  kind TEXT NOT NULL CHECK (kind IN ('resume','jd','form')),
  origin TEXT NOT NULL DEFAULT 'generated' CHECK (origin IN ('generated','uploaded','platform')),  -- uploaded：你拖进来的 PDF；platform：BOSS 在线简历
  version INTEGER NOT NULL DEFAULT 1,                   -- 改过简历重投、HR 要了新版时加一版
  sha256 TEXT NOT NULL, path TEXT NOT NULL,           -- 原文件只在本机
  text_path TEXT,                                       -- 抽出并脱敏后的文字，交给模型的只有这份
  source_path TEXT,                                     -- App 排的简历：当时的 .typ，和 PDF 一样只读
  template_version TEXT,                                -- App 排的简历：模板和版本，如 twocol@1
  engine_version TEXT,                                  -- 排版程序和版本，如 typst-0.15.1
  created_at INTEGER NOT NULL,
  UNIQUE (application_id, kind, version)
) STRICT;

CREATE TABLE messages (                                 -- 原文只在本机
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('email','boss')),
  thread_key TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  application_id INTEGER REFERENCES applications(id),
  body TEXT NOT NULL,
  parsed TEXT CHECK (parsed IS NULL OR json_valid(parsed)),
  received_at INTEGER NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX messages_thread ON messages(thread_key, received_at);
CREATE INDEX messages_app ON messages(application_id);

CREATE TABLE mail_accounts (
  id INTEGER PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  imap_host TEXT NOT NULL,
  cursors TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cursors)),  -- 每个文件夹的 uidvalidity、last_uid
  synced_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE app_events (                               -- 只追加
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  from_status TEXT, to_status TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('email','chat','assistant','manual')),  -- assistant：你在助手里说的
  message_id INTEGER REFERENCES messages(id),
  quote TEXT,                                           -- 依据的原话
  confirmed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX app_events_application ON app_events(application_id);
CREATE INDEX app_events_message ON app_events(message_id);

CREATE TABLE offers (
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL UNIQUE REFERENCES applications(id),
  job_type TEXT NOT NULL CHECK (job_type IN ('campus','intern','social')),
  fields TEXT NOT NULL CHECK (json_valid(fields)),      -- 各维度的值和出处
  deadline INTEGER,
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','accepted','declined')),
  decided_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

-- 面试
CREATE TABLE interviews (
  id INTEGER PRIMARY KEY,
  application_id INTEGER REFERENCES applications(id),  -- 模拟面试可以不挂投递
  kind TEXT NOT NULL CHECK (kind IN ('mock','real','assessment')),  -- assessment：笔试、测评的时段，面试护盾按它开
  round TEXT, scheduled_at INTEGER, duration_s INTEGER,
  transcript_path TEXT,                                 -- transcripts/ 下的 JSON
  recap TEXT CHECK (recap IS NULL OR json_valid(recap)),  -- 3 分钟速记：被问到的、答得不好的、面试官透露的
  review TEXT CHECK (review IS NULL OR json_valid(review)),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX interviews_application ON interviews(application_id);

CREATE TABLE agenda_items (                             -- 日程看板只读这张表
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('deadline','assessment','interview','offer_reply','custom')),
  title TEXT NOT NULL,
  starts_at INTEGER NOT NULL, ends_at INTEGER, all_day INTEGER NOT NULL DEFAULT 0,
  application_id INTEGER REFERENCES applications(id),
  job_id INTEGER REFERENCES jobs(id),
  interview_id INTEGER REFERENCES interviews(id),
  source_event_id INTEGER REFERENCES app_events(id),     -- 依据：哪封邮件、哪段聊天、哪张卡片
  remind_before_s INTEGER,
  done_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX agenda_items_starts ON agenda_items(starts_at);
CREATE INDEX agenda_items_application ON agenda_items(application_id);
CREATE INDEX agenda_items_job ON agenda_items(job_id);
CREATE INDEX agenda_items_interview ON agenda_items(interview_id);
CREATE INDEX agenda_items_source ON agenda_items(source_event_id);

CREATE TABLE mianjing (                                 -- 只存链接和摘要
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  role TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE, site TEXT NOT NULL,
  summary TEXT NOT NULL,
  published_at INTEGER, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX mianjing_company ON mianjing(company_id);

CREATE TABLE application_briefs (                     -- 每个投递一份归纳和备面简报
  application_id INTEGER PRIMARY KEY REFERENCES applications(id),
  content TEXT NOT NULL CHECK (json_valid(content)),
  model TEXT NOT NULL, prompt_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE questions (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id),          -- 答疑来的题可以没有公司
  role TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('project','basics','coding','hr')),
  text TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'mianjing' CHECK (origin IN ('mianjing','qa','manual')),
  answer TEXT,                                          -- 答案要点
  sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),
  due_at INTEGER, interval_days REAL, ease REAL, reps INTEGER,   -- SM-2 复习（1.5 版用）
  mentions INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX questions_company ON questions(company_id);
CREATE TABLE question_sources (
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  mianjing_id INTEGER NOT NULL REFERENCES mianjing(id) ON DELETE CASCADE,
  PRIMARY KEY (question_id, mianjing_id)
) STRICT;
CREATE INDEX question_sources_mianjing ON question_sources(mianjing_id);
CREATE TABLE question_claims (
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  PRIMARY KEY (question_id, claim_id)
) STRICT;
CREATE INDEX question_claims_claim ON question_claims(claim_id);

-- 能力与记忆
CREATE TABLE skills (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL,                                 -- 后端
  name TEXT NOT NULL,                                   -- 消息队列
  synonyms TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(synonyms)),
  UNIQUE (domain, name)
) STRICT;
CREATE TABLE rubrics (
  skill_id INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  grade TEXT NOT NULL CHECK (grade IN ('A','B','C','D','E')),
  criterion TEXT NOT NULL,
  confirmed_at INTEGER,
  PRIMARY KEY (skill_id, grade)
) STRICT;
CREATE TABLE skill_grades (                             -- 只追加，最新一条是当前档位
  id INTEGER PRIMARY KEY,
  skill_id INTEGER NOT NULL REFERENCES skills(id),
  grade TEXT CHECK (grade IN ('A','B','C','D','E')),   -- 空表示缺少证据
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  model TEXT NOT NULL, prompt_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX skill_grades_latest ON skill_grades(skill_id, created_at DESC);

CREATE TABLE memory_facts (                             -- 同一事实的各版本挂在这里
  id INTEGER PRIMARY KEY,
  attr TEXT NOT NULL,                                   -- 属性，从固定列表里选，如 pref.city、recent.unavailable
  target_id INTEGER REFERENCES targets(id),             -- 作用域：空表示全局，否则是某个求职方向
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX memory_facts_target ON memory_facts(target_id);
CREATE INDEX memory_facts_attr ON memory_facts(attr, target_id);
CREATE TABLE memories (                                 -- 每个版本一行
  id INTEGER PRIMARY KEY,
  fact_id INTEGER NOT NULL REFERENCES memory_facts(id),
  version INTEGER NOT NULL,                             -- 唯一约束兼作乐观锁
  type TEXT NOT NULL CHECK (type IN ('preference','recent','performance')),
  condition TEXT,                                       -- 适用条件，如「仅实习」
  content TEXT NOT NULL,                                -- 删除后清空
  source_class TEXT NOT NULL CHECK (source_class IN ('stated','observed','inferred')),  -- 用户提供、外部观察、模型推断
  status TEXT NOT NULL CHECK (status IN ('candidate','active','disputed','retired','deleted')),
  uses TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(uses)),
  send_form TEXT,                                       -- 发给模型时的说法
  in_core INTEGER NOT NULL DEFAULT 0,                   -- 是否进「关于你」
  valid_from INTEGER, valid_to INTEGER,                 -- 有效期：现实中何时成立
  recorded_at INTEGER NOT NULL, superseded_at INTEGER,  -- 记录期：这个版本在系统里何时算数
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (fact_id, version)
) STRICT;
CREATE UNIQUE INDEX memories_one_current ON memories(fact_id) WHERE superseded_at IS NULL;  -- 每个事实只有一个当前版本
CREATE INDEX memories_live ON memories(status, type) WHERE superseded_at IS NULL;
CREATE VIRTUAL TABLE memories_fts USING fts5(content, send_form, content='memories', content_rowid='id', tokenize='trigram');
INSERT INTO memories_fts(memories_fts, rank) VALUES ('secure-delete', 1);  -- 删除时真正抹掉索引里的词，要 SQLite 3.44+
-- +goose StatementBegin
CREATE TRIGGER memories_fts_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content, send_form) VALUES (new.id, new.content, new.send_form);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER memories_fts_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, send_form) VALUES ('delete', old.id, old.content, old.send_form);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER memories_fts_au AFTER UPDATE OF content, send_form ON memories BEGIN  -- 清空内容也走这里，先用旧值删索引
  INSERT INTO memories_fts(memories_fts, rowid, content, send_form) VALUES ('delete', old.id, old.content, old.send_form);
  INSERT INTO memories_fts(rowid, content, send_form) VALUES (new.id, new.content, new.send_form);
END;
-- +goose StatementEnd
CREATE TABLE memory_evidence (                          -- 证据挂在事实上，同一来源只算一次
  id INTEGER PRIMARY KEY,
  fact_id INTEGER NOT NULL REFERENCES memory_facts(id),
  memory_id INTEGER REFERENCES memories(id),            -- 哪个版本引入的
  source_kind TEXT NOT NULL CHECK (source_kind IN ('conversation_item','message','form','mock','application','memory')),  -- memory：由别的记忆派生
  source_ref TEXT NOT NULL,
  quote TEXT,                                           -- 原话片段，删除时清空
  created_at INTEGER NOT NULL,
  UNIQUE (fact_id, source_kind, source_ref)
) STRICT;
CREATE INDEX memory_evidence_memory ON memory_evidence(memory_id);
CREATE TABLE memory_tombstones (                        -- 只记编号、属性和时间，不存任何原文
  id INTEGER PRIMARY KEY,
  fact_id INTEGER NOT NULL REFERENCES memory_facts(id),
  attr TEXT NOT NULL, target_id INTEGER REFERENCES targets(id),
  excluded_sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(excluded_sources)),  -- 不再参与抽取的来源编号
  deleted_at INTEGER NOT NULL,                          -- 证据全都早于这个时间的同属性候选一律丢弃
  purged_at INTEGER,                                    -- 后台清理完成的时间
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX memory_tombstones_fact ON memory_tombstones(fact_id);
CREATE INDEX memory_tombstones_target ON memory_tombstones(target_id);
CREATE INDEX memory_tombstones_attr ON memory_tombstones(attr, target_id, deleted_at);

-- 助手、任务、记账
CREATE TABLE conversations (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','waiting','done','stopped')),
  leaf_id INTEGER,                                      -- 当前停在哪条记录
  memory_opt_out INTEGER NOT NULL DEFAULT 0,            -- 「不用于记忆」
  inbox TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inbox)),   -- 排队的插话和追加
  memory_cursor INTEGER,                                -- 记忆抽到了哪条
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE conversation_items (                       -- 只追加的树，参考 Pi 的会话格式
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES conversation_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('user','assistant','tool','event',
                                     'compaction','context_edit','model_change',
                                     'memory_snapshot','memory_update','external')),  -- 「关于你」快照和中途更新；external：你贴进来的外部原文，不算你的话
  content TEXT NOT NULL CHECK (json_valid(content)),    -- 发给模型的部分（脱敏后）
  details TEXT CHECK (details IS NULL OR json_valid(details)),  -- 只给界面：原文摘录、列表、引用
  model TEXT,                                           -- 回答它的模型；换模型后据此不再发旧的思考内容
  tool_state TEXT CHECK (tool_state IN ('started','done','error','interrupted')),  -- 唯一会改的列
  client_id TEXT,                                       -- 界面发送时带的编号，去重
  created_at INTEGER NOT NULL,
  UNIQUE (conversation_id, client_id)
) STRICT;
CREATE INDEX conversation_items_parent ON conversation_items(parent_id);
-- compaction 的 content：summary、first_kept_id、tokens_before、records（累积的记录编号）
-- context_edit 的 content：target_id、replacement（null 表示从发给模型的内容里去掉）
-- memory_snapshot 的 content：进快照的记忆版本编号列表，每次请求时渲染成文字；删掉的版本内容已清空，自然跳过
-- external 的 content：解析出的字段；原文只在 details 里，不发给助手

CREATE TABLE placeholder_map (                          -- 占位符对照，App 重启后照样还原
  id INTEGER PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('conversation','task','interview')),
  scope_id INTEGER NOT NULL,
  token TEXT NOT NULL,                                  -- ⟦ORG_1⟧
  category TEXT NOT NULL,                               -- ORG、SCHOOL、NAME、PHONE……
  plain TEXT,                                           -- 公司、学校这类公开名称存原文
  registry_key TEXT REFERENCES registry_fields(key),    -- 你自己的个人信息只存登记库的键
  sealed BLOB,                                          -- 消息里别人的个人信息（如 HR 的电话）加密后存
  created_at INTEGER NOT NULL,
  UNIQUE (scope_kind, scope_id, token),
  CHECK ((plain IS NOT NULL) + (registry_key IS NOT NULL) + (sealed IS NOT NULL) = 1)
) STRICT;
CREATE INDEX placeholder_map_registry ON placeholder_map(registry_key);

CREATE TABLE proposals (                                -- 确认卡片，「待处理」页
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  items TEXT NOT NULL CHECK (json_valid(items)),        -- 每条带目标记录的 updated_at，执行前比对，变了就作废
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','done','partial')),
  source TEXT NOT NULL CHECK (source IN ('conversation','task','system')),
  source_id INTEGER,
  expires_at INTEGER, decided_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX proposals_open ON proposals(status, created_at);

CREATE TABLE site_playbooks (                           -- 站点经验：数据，不是代码；不存你的值
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,                             -- 域名，或认出的网申系统（moka、beisen、feishu……）
  entry TEXT CHECK (entry IS NULL OR json_valid(entry)),        -- 找入口的步骤
  fields TEXT CHECK (fields IS NULL OR json_valid(fields)),     -- 字段标签 → 登记库的键
  list_rule TEXT CHECK (list_rule IS NULL OR json_valid(list_rule)),
  success_count INTEGER NOT NULL DEFAULT 0, fail_count INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE schedules (
  id INTEGER PRIMARY KEY,
  rule TEXT NOT NULL,                                   -- daily 08:00
  task_kind TEXT NOT NULL,
  params TEXT NOT NULL CHECK (json_valid(params)),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  platform TEXT,
  params TEXT NOT NULL CHECK (json_valid(params)),
  state TEXT NOT NULL CHECK (state IN ('queued','running','done','waiting_user','canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER, next_run_at INTEGER NOT NULL,
  schedule_id INTEGER REFERENCES schedules(id),
  trace_id TEXT NOT NULL, last_error TEXT,
  idempotency_key TEXT,                                 -- 助手调工具开任务时用调用编号，重跑找回同一个任务
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX tasks_schedule ON tasks(schedule_id);
CREATE UNIQUE INDEX tasks_idem ON tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX tasks_ready ON tasks(state, next_run_at);
CREATE INDEX tasks_platform ON tasks(platform, state);

CREATE TABLE outward_actions (                          -- 防重发的依据
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('greet','apply','send_resume','email','chat')),  -- email 1.5 版才用
  target_ref TEXT NOT NULL,                             -- 岗位、聊天对象或收件人
  payload_hash TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,                             -- 打招呼、投递：对象；发简历：对象 + 简历版本；聊天：卡片条目
  proposal_id INTEGER REFERENCES proposals(id),
  task_id INTEGER REFERENCES tasks(id),
  state TEXT NOT NULL CHECK (state IN ('intended','clicked','confirmed','failed','unknown','canceled')),  -- canceled：你核实后确认没发出
  receipt TEXT CHECK (receipt IS NULL OR json_valid(receipt)),
  trace_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX outward_actions_proposal ON outward_actions(proposal_id);
CREATE INDEX outward_actions_task ON outward_actions(task_id);
-- 失败的和已取消的可以重发
CREATE UNIQUE INDEX outward_once ON outward_actions(kind, dedupe_key)
  WHERE state NOT IN ('failed','canceled');

CREATE TABLE usage (                                    -- 模型、搜索、读网页、语音的每次调用
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('llm','search','fetch','speech')),
  task TEXT NOT NULL,                                   -- 解析 JD、助手、面试官……
  provider TEXT NOT NULL, model TEXT,
  input_tokens INTEGER, output_tokens INTEGER, units INTEGER,
  cache_read_tokens INTEGER, cache_write_tokens INTEGER,  -- 前缀缓存命中按低价算
  currency TEXT NOT NULL DEFAULT 'CNY',             -- 服务商计价的币种
  cost_micro INTEGER,                                   -- 原币种的百万分之一；空表示单价未知
  cost_micro_cny INTEGER,                               -- 按设置里的汇率折算，算月度上限用
  conversation_id INTEGER REFERENCES conversations(id),
  task_id INTEGER REFERENCES tasks(id),
  trace_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_conversation ON usage(conversation_id);
CREATE INDEX usage_task ON usage(task_id);
CREATE INDEX usage_month ON usage(created_at);

-- 其他
CREATE TABLE github_repos (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL UNIQUE,
  selected INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL CHECK (json_valid(meta)),
  synced_at INTEGER
) STRICT;
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL
) STRICT;

-- 外键列索引（SQLite 不会自动建）
CREATE INDEX claims_experience ON claims(experience_id);
CREATE INDEX claim_sources_claim ON claim_sources(claim_id);
