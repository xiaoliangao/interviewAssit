package store

import (
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration10PurgeSummaryJobs(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	old, err := sql.Open("sqlite", sqliteURL(filepath.Join(dir, "app.db"), "_pragma=foreign_keys(1)"))
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	old.SetMaxOpenConns(1)
	source, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	p, err := goose.NewProvider(goose.DialectSQLite3, old, source, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 9); err != nil {
		t.Fatal(err)
	}

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := old.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(query, err)
		}
	}
	exec(`INSERT INTO companies(id,name,updated_at) VALUES(1,'示例公司',1);
	      INSERT INTO targets(id,name,job_type,created_at,updated_at) VALUES(1,'方向','social',1,1);
	      INSERT INTO conversations(id,title,status,created_at,updated_at) VALUES(1,'岗位','active',1,1)`)
	const job = `INSERT INTO jobs(id,platform,external_id,source,company_id,title,dedupe_key,fetched_at,created_at,updated_at)
	             VALUES(?1,'boss','ext-'||?1,'collect',1,'岗位检索','key-'||?1,1,1,1)`
	const card = `INSERT INTO proposals(kind,title,source,status,created_at,updated_at,items)
	              VALUES('outreach.draft','草稿','system',%s,1,1,%s)`
	const action = `INSERT INTO outward_actions(kind,target_ref,payload_hash,dedupe_key,state,trace_id,created_at,updated_at)
	                VALUES('send_resume',%s,'hash','dedupe-'||?1,'failed','trace',1,1)`
	const task = `INSERT INTO tasks(id,kind,state,params,next_run_at,trace_id,created_at,updated_at)
	              VALUES(?1,?2,?3,?4,1,'trace',1,1)`
	cases := []struct {
		id    int
		name  string
		setup string
		keep  bool
	}{
		{1, "无业务引用", `INSERT INTO job_marks VALUES('other','ext-'||?1,'deleted','其他平台',1)`, false},
		{2, "其他平台", `UPDATE jobs SET platform='web' WHERE id=?1`, true},
		{3, "其他来源", `UPDATE jobs SET source='manual' WHERE id=?1`, true},
		{4, "已有正文", `UPDATE jobs SET jd_text='职位描述' WHERE id=?1`, true},
		{5, "已收藏", `UPDATE jobs SET starred_at=1 WHERE id=?1`, true},
		{6, "已招呼", `UPDATE jobs SET greeted_at=1 WHERE id=?1; DELETE FROM job_marks WHERE external_id='ext-'||?1`, true},
		{7, "回复状态", `UPDATE jobs SET reply_state='replied' WHERE id=?1`, true},
		{8, "非开放", `UPDATE jobs SET status='expired' WHERE id=?1`, true},
		{9, "已有投递", `INSERT INTO applications(job_id,target_id,channel,status,created_at,updated_at) VALUES(?1,1,'boss','draft',1,1)`, true},
		{10, "同平台编号已标记", `INSERT INTO job_marks VALUES('boss','ext-'||?1,'archived','保留',1)`, true},
		{11, "旧卡片目标", fmt.Sprintf(card, "'pending'", `json_array(json_object('target','jobs/'||?1))`), true},
		{12, "已批准卡片的内嵌编号", fmt.Sprintf(card, "'approved'", `json_object('items',json_array(json_object('payload',json_object('job_id',?1))))`), true},
		{13, "动态卡的编号列表", fmt.Sprintf(card, "'pending'", `json_array(json_object('payload',json_object('job_ids',json_array(99,?1))))`), true},
		{14, "草稿", `INSERT INTO settings VALUES('outreach.draft:1:0',json_object('job_id',?1),1)`, true},
		{15, "发送请求", `INSERT INTO settings VALUES('outreach.request:1',json_object('items',json_array(json_object('job_id',?1))),1)`, true},
		{16, "对外动作", fmt.Sprintf(action, "'jobs/'||?1"), true},
		{17, "招呼语图片", fmt.Sprintf(action, "'greeting-images/'||?1"), true},
		{18, "定制简历", `INSERT INTO resume_versions(job_id,target_id,kind,title,content,created_at,updated_at) VALUES(?1,1,'tailored','简历','{}',1,1)`, true},
		{19, "日程", `INSERT INTO agenda_items(job_id,kind,title,starts_at,created_at,updated_at) VALUES(?1,'custom','日程',1,1,1)`, true},
		{20, "运行中的评分", "", true},
		{21, "其他业务任务", "", true},
		{22, "定时任务参数", `INSERT INTO schedules(rule,task_kind,params,created_at,updated_at) VALUES('daily 09:00','tailor.draft',json_object('job_id',?1),1,1)`, true},
		{23, "方向推荐引用", `INSERT INTO settings VALUES('target.recommend.cache',json_array(json_object('kind','job','id',?1)),1)`, true},
		{24, "对话摘要", `INSERT INTO conversation_items(conversation_id,kind,content,created_at) VALUES(1,'compaction',json_object('records',json_object('jobs',json_array(?1))),1)`, true},
		{25, "对话读取岗位", `INSERT INTO conversation_items(conversation_id,kind,content,created_at) VALUES(1,'assistant',
			json_object('parts',json_array(json_object('tool_call',json_object('id','read','name','jobs.get','arguments',CAST(json_object('id',?1) AS TEXT))))),1)`, true},
		{26, "岗位搜索结果", `INSERT INTO conversation_items(id,conversation_id,kind,content,created_at) VALUES(100,1,'assistant','{"parts":[{"tool_call":{"id":"search","name":"jobs.search","arguments":"{}"}}]}',1);
			INSERT INTO conversation_items(conversation_id,kind,content,details,created_at) VALUES(1,'tool','{}',
			json_object('response_id',100,'call_id','search','data',json_array(json_object('id',?1))),1)`, true},
		{27, "卡片的其他编号", fmt.Sprintf(card, "'pending'", `json_array(json_object('payload',json_object('target_id',?1,'target_ref','jobs/'||?1||'0')))`), false},
		{28, "旧格式评分批次", "", true},
	}
	for _, tc := range cases {
		exec(job, tc.id)
		exec(`INSERT INTO job_scores(job_id,target_id,detail,model,prompt_version,created_at) VALUES(?1,1,'{}','示例','1',1)`, tc.id)
		if tc.setup != "" {
			exec(tc.setup, tc.id)
		}
	}
	exec(task, 1, "rank.score", "waiting_user", `{"job_ids":[2,1,3,27,2],"target_id":1}`)
	exec(task, 2, "rank.score", "queued", `{"job_ids":[1,27]}`)
	exec(task, 3, "rank.score", "waiting_user", `{"job_ids":[1]}`)
	exec(task, 4, "rank.score", "done", `{"job_ids":[1]}`)
	exec(task, 5, "rank.score", "queued", `{"job_ids":[]}`)
	exec(task, 6, "rank.score", "running", `{"job_ids":[20]}`)
	exec(task, 7, "tailor.draft", "queued", `{"job_id":21}`)
	exec(task, 8, "rank.score", "waiting_user", `{"job_ids":["28"]}`)

	// 从应用入口升级，备份应保留清理前的原始行。
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	check := func(t *testing.T, conn *sql.DB, want, query string, args ...any) {
		t.Helper()
		var got string
		if err := conn.QueryRowContext(ctx, query, args...).Scan(&got); err != nil || got != want {
			t.Errorf("%s：得到 %q，期望 %q，错误 %v", query, got, want, err)
		}
	}
	backups, err := filepath.Glob(filepath.Join(dir, "backups", "migrations", "*", "app.db"))
	if err != nil || len(backups) != 1 {
		t.Fatal("迁移备份", backups, err)
	}
	backup, err := sql.Open("sqlite", sqliteURL(backups[0], "mode=ro"))
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	check(t, backup, "9", `SELECT max(version_id) FROM goose_db_version`)
	check(t, backup, "1", `SELECT count(*) FROM jobs WHERE id=1`)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := "0"
			if tc.keep {
				want = "1"
			}
			check(t, db.reader, want, `SELECT count(*) FROM jobs WHERE id=?`, tc.id)
			check(t, db.reader, want, `SELECT count(*) FROM job_scores WHERE job_id=?`, tc.id)
			check(t, db.reader, want, `SELECT count(*) FROM jobs_fts WHERE jobs_fts MATCH '岗位检索' AND rowid=?`, tc.id)
		})
	}
	check(t, db.reader, "2", `SELECT count(*) FROM job_marks`)
	check(t, db.reader, "0", `SELECT count(*) FROM pragma_foreign_key_check`)
	for i, want := range []string{
		`waiting_user {"job_ids":[2,3,2],"target_id":1}`, `canceled {"job_ids":[]}`, `canceled {"job_ids":[]}`,
		`done {"job_ids":[]}`, `queued {"job_ids":[]}`, `running {"job_ids":[20]}`, `queued {"job_id":21}`, `waiting_user {"job_ids":["28"]}`,
	} {
		check(t, db.reader, want, `SELECT state||' '||params FROM tasks WHERE id=?`, i+1)
	}
	check(t, db.reader, "0", `SELECT count(*) FROM tasks WHERE id >= 5 AND updated_at <> 1`)
	exec(job, 1)
	check(t, db.reader, "0", `SELECT count(*) FROM job_marks WHERE platform='boss' AND external_id='ext-1'`)
	exec(`DELETE FROM jobs WHERE id=1`)
	check(t, db.reader, "deleted", `SELECT mark FROM job_marks WHERE platform='boss' AND external_id='ext-1'`)
}
