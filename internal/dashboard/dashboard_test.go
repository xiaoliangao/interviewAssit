package dashboard

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"cv/internal/store"
)

func dashboardFixture(t *testing.T) (*store.DB, *Service, time.Time) {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.FixedZone("CST", 8*3600))
	s := New(Deps{DB: db, Now: func() time.Time { return now }})
	writeSQL(t, db, `
INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'后端开发','campus',1,1),(2,'基础架构','campus',1,1);
INSERT INTO companies (id,name,updated_at) VALUES (1,'示例科技',1);`)
	return db, s, now
}

func writeSQL(t *testing.T, db *store.DB, text string, args ...any) {
	t.Helper()
	err := db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), text, args...)
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func readSQL(t *testing.T, db *store.DB, text string, args []any, dest ...any) {
	t.Helper()
	err := db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), text, args...).Scan(dest...)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDashboardMatchesSQL(t *testing.T) {
	db, service, now := dashboardFixture(t)
	ms := now.UnixMilli()
	weekDate := now.AddDate(0, 0, -1).UnixMilli()
	monthDate := now.AddDate(0, 0, -6).UnixMilli()
	oldDate := now.AddDate(0, 0, -20).UnixMilli()
	future := now.AddDate(0, 0, 1).UnixMilli()
	writeSQL(t, db, `WITH job_dates(id, at) AS (VALUES (1,?1),(2,?1),(3,?1),(4,?2),(5,?3),(6,?1),(7,?1),(8,?4))
INSERT INTO jobs (id,platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at)
SELECT id,'manual',CAST(id AS TEXT),1,'示例岗位',CAST(id AS TEXT),at,at,at FROM job_dates;
INSERT INTO applications (id,job_id,target_id,channel,status,applied_at,created_at,updated_at) VALUES
 (1,1,1,'official','offer',?1,?1,?1),(2,2,1,'boss','greeted',NULL,?1,?1),(3,3,2,'boss','applied',?1,?1,?1),
 (4,4,2,'referral','assessment',?2,?2,?2),(5,5,1,'official','rejected',?3,?3,?3),(6,6,1,'official','draft',NULL,?1,?1),
 (7,7,1,'boss','closed',NULL,?1,?1);
INSERT INTO app_events (id,application_id,to_status,basis,confirmed_at,created_at) VALUES
 (1,1,'interviewing','assistant',?1,?1),(2,3,'greeted','manual',?1,?1),(3,7,'greeted','manual',?1,?1);
INSERT INTO messages (id,channel,thread_key,direction,application_id,body,flags,received_at,created_at) VALUES
 (1,'email','mail-1','in',1,'发来 Offer。','["noreply","ats"]',?1,?1),
 (2,'boss','thread-2','in',2,'已读。','["greeting_receipt"]',?1,?1),
 (3,'boss','thread-3','in',3,'请发简历。','["resume_request"]',?1,?1),
 (4,'boss','thread-3','in',3,'请问如何称呼。','[]',?1,?1),
 (5,'email','mail-4','in',4,'自动回执。','["auto_reply"]',?2,?2),
 (6,'email','mail-5','in',5,'未通过。','[]',?3,?3),
 (7,'boss','thread-7','in',7,'这个岗位已满。','[]',?1,?1),
 (8,'email','mail-4','in',4,'未来测试。','[]',?4,?4);
INSERT INTO job_scores (id,job_id,target_id,resume_score,target_score,detail,model,prompt_version,created_at) VALUES
 (1,1,1,58,90,'{}','示例','v1',?2),(2,1,1,82,80,'{}','示例','v2',?1),(3,2,1,70,80,'{}','示例','v1',?1),
 (4,3,2,60,90,'{}','示例','v1',?1),(5,4,2,81,79,'{}','示例','v1',?2),(6,5,1,80,75,'{}','示例','v1',?3),
 (7,6,1,99,90,'{}','示例','v1',?4),(8,6,1,59,90,'{}','示例','v1',?1);
INSERT INTO usage (id,kind,task,provider,input_tokens,trace_id,created_at) VALUES
 (1,'llm','assistant','示例',1000000,'sample',?1),(2,'llm','resume_rewrite','示例',2000000,'sample',?1),
 (3,'llm','score','示例',3000000,'sample',?2),(4,'llm','interviewer','示例',4000000,'sample',?1),
 (5,'speech','voice.tts','示例',500000,'sample',?1),(6,'speech','voice.stt','示例',NULL,'sample',?1),
 (7,'llm','assistant','示例',9000000,'sample',?3),
 (8,'llm','ability.draft','示例',80,'sample',?1),(9,'llm','assessment','示例',90,'sample',?1),
 (10,'llm','target.recommend.candidates','示例',100,'sample',?1);
INSERT INTO agenda_items (id,kind,title,starts_at,done_at,created_at,updated_at) VALUES
 (1,'interview','示例一面',?4,NULL,?1,?1),(2,'offer_reply','已处理的截止时间',?4,?1,?1,?1),
 (3,'deadline','先前的截止时间',?2,NULL,?1,?1),(4,'assessment','示例测评',?4,NULL,?1,?1);`, weekDate, monthDate, oldDate, future)
	for _, period := range []Period{Week, Month, All} {
		t.Run(string(period), func(t *testing.T) {
			start := int64(0)
			switch period {
			case Week:
				start = time.Date(2026, 12, 7, 0, 0, 0, 0, now.Location()).UnixMilli()
			case Month:
				start = time.Date(2026, 12, 1, 0, 0, 0, 0, now.Location()).UnixMilli()
			}
			got, err := service.Summary(t.Context(), period)
			if err != nil || (start != 0 && (got.StartAt == nil || *got.StartAt != start)) || got.AsOf != ms {
				t.Fatalf("统计周期：%+v %v", got, err)
			}
			var want Counts
			readSQL(t, db, `WITH cohort AS (SELECT id,status FROM applications WHERE applied_at BETWEEN ?1 AND ?2),
 reply AS (SELECT DISTINCT application_id FROM messages WHERE direction='in' AND received_at <= ?2
          AND instr(flags,'auto_reply')=0 AND instr(flags,'greeting_receipt')=0),
 interview AS (SELECT DISTINCT application_id FROM app_events WHERE to_status='interviewing')
 SELECT count(*), count(reply.application_id), count(interview.application_id), count(*) FILTER (WHERE status='offer')
 FROM cohort LEFT JOIN reply ON cohort.id=reply.application_id LEFT JOIN interview ON cohort.id=interview.application_id`,
				[]any{start, ms}, &want.Applied, &want.Replied, &want.Interview, &want.Offer)
			want.ReplyRate = float64(want.Replied) / float64(want.Applied)
			if got.Counts != want {
				t.Fatalf("统计数量=%+v SQL=%+v", got.Counts, want)
			}
			var collected, high int
			readSQL(t, db, `WITH latest AS (SELECT job_id,resume_score,ROW_NUMBER() OVER(PARTITION BY job_id,target_id ORDER BY created_at DESC,id DESC) rn
 FROM job_scores WHERE created_at <= ?2)
 SELECT count(*),count(*) FILTER (WHERE id IN (SELECT job_id FROM latest WHERE rn=1 AND resume_score >= 70))
 FROM jobs WHERE created_at BETWEEN ?1 AND ?2`, []any{start, ms}, &collected, &high)
			wantFunnel := []int{collected, high, want.Applied, want.Replied, want.Interview, want.Offer}
			for i, row := range got.Funnel {
				if row.Count != wantFunnel[i] {
					t.Fatalf("漏斗 %s=%d SQL=%d", row.Key, row.Count, wantFunnel[i])
				}
			}
			for _, row := range got.ByChannel {
				var total, replied int
				condition, param := "a.channel=?3 AND a.applied_at >= ?1 AND a.applied_at <= ?2", any(row.Key)
				if row.Key == "boss_greeting" {
					condition, param = "a.channel=?3 AND a.created_at >= ?1 AND a.created_at <= ?2", "boss"
				}
				readSQL(t, db, `SELECT count(DISTINCT a.id),count(DISTINCT m.application_id) FROM applications a LEFT JOIN messages m
 ON a.id=m.application_id AND m.direction='in' AND m.received_at <= ?2
 AND instr(m.flags,'auto_reply')=0 AND instr(m.flags,'greeting_receipt')=0 WHERE `+condition,
					[]any{start, ms, param}, &total, &replied)
				if row.Total != total || row.Replied != replied || row.Rate != float64(replied)/float64(total) {
					t.Fatalf("渠道统计：%+v，SQL=%d/%d", row, replied, total)
				}
			}
			if len(got.ByChannel) < 2 || got.ByChannel[0].Key != "boss_greeting" || got.ByChannel[0].Total != 3 {
				t.Fatalf("BOSS 打招呼应单列：%+v", got.ByChannel)
			}
			for _, row := range got.ByTarget {
				var total, replied int
				readSQL(t, db, `SELECT count(DISTINCT a.id),count(DISTINCT m.application_id) FROM applications a LEFT JOIN messages m
 ON a.id=m.application_id AND m.direction='in' AND m.received_at <= ?2 AND instr(m.flags,'auto_reply')=0
 WHERE a.applied_at BETWEEN ?1 AND ?2 AND a.target_id=?3`, []any{start, ms, row.TargetID}, &total, &replied)
				if row.Total != total || row.Replied != replied || row.Rate != float64(replied)/float64(total) {
					t.Fatalf("方向统计：%+v，SQL=%d/%d", row, replied, total)
				}
			}
			var calls, tokens int64
			startMonth := time.Date(2026, 12, 1, 0, 0, 0, 0, now.Location()).UnixMilli()
			endMonth := time.Date(2027, 1, 1, 0, 0, 0, 0, now.Location()).UnixMilli()
			readSQL(t, db, `SELECT count(*), sum(input_tokens) FROM usage WHERE created_at >= ?1 AND created_at < ?2`, []any{startMonth, endMonth}, &calls, &tokens)
			filters := map[string]string{
				"assistant": "task='assistant'", "resume": "task='resume_rewrite'", "score": "task='score'",
				"mock_interview": "(kind='speech' OR task='interviewer')", "ability": "task IN ('ability.draft','assessment')",
				"target_recommend": "task='target.recommend.candidates'",
			}
			if got.MonthlyUsage.Calls != calls || got.MonthlyUsage.Tokens != tokens || len(got.MonthlyUsage.ByPurpose) != len(filters) {
				t.Fatalf("月度用量：%+v SQL=%d/%d", got.MonthlyUsage, calls, tokens)
			}
			for _, row := range got.MonthlyUsage.ByPurpose {
				if row.Key == "ability" && row.Label != "能力" || row.Key == "target_recommend" && row.Label != "方向推荐" {
					t.Fatalf("用量分组名称：%+v", row)
				}
				var calls, tokens int64
				readSQL(t, db, `SELECT count(*),sum(input_tokens)
 FROM usage WHERE created_at >= ?1 AND created_at < ?2 AND `+filters[row.Key], []any{startMonth, endMonth}, &calls, &tokens)
				if row.Calls != calls || row.Tokens != tokens {
					t.Fatalf("按用途用量：%+v SQL=%d,%d", row, calls, tokens)
				}
			}
			var upcoming int
			readSQL(t, db, `SELECT count(*) FROM agenda_items WHERE starts_at>?1 AND starts_at<?2 AND done_at IS NULL`,
				[]any{ms, now.AddDate(0, 0, 7).UnixMilli()}, &upcoming)
			if len(got.Upcoming) != upcoming || got.Feedback != nil {
				t.Fatalf("近期安排或回流：%+v %+v", got.Upcoming, got.Feedback)
			}
			if period == Month {
				raw, err := json.Marshal(got)
				if err != nil {
					t.Fatal(err)
				}
				t.Logf("evidence dashboard %s", raw)
			}
		})
	}
}

func TestFeedbackAfterTwentyAndExplicitThreshold(t *testing.T) {
	db, service, now := dashboardFixture(t)
	writeSQL(t, db, `WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM ids WHERE id<20)
 INSERT INTO jobs (id,platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at)
 SELECT id,'manual',CAST(id AS TEXT),1,'示例岗位',CAST(id AS TEXT),?1,?1,?1 FROM ids;
 INSERT INTO applications (id,job_id,target_id,channel,status,applied_at,created_at,updated_at)
 SELECT id,id,1,'official',CASE WHEN id<9 THEN 'rejected' WHEN id=20 THEN 'applied' ELSE 'closed' END,?1,?1,?1 FROM jobs;
 INSERT INTO job_scores (id,job_id,target_id,resume_score,target_score,detail,model,prompt_version,created_at)
 SELECT id,id,1,CASE WHEN id<9 THEN 84 ELSE 70 END,78,'{"weights":"示例"}','示例','v1',?1 FROM jobs;
 INSERT INTO app_events (id,application_id,to_status,basis,confirmed_at,created_at)
 SELECT id,id,'interviewing','assistant',?1,?1 FROM jobs WHERE id<9;
 INSERT INTO settings (key,value,updated_at) VALUES ('rank.weights','{"示例":42}',?1);`, now.UnixMilli()-1)
	nineteen, err := service.Summary(t.Context(), All)
	if err != nil || nineteen.Feedback != nil || nineteen.Threshold != 70 {
		t.Fatalf("19 个结案：%+v %v", nineteen.Feedback, err)
	}
	writeSQL(t, db, "UPDATE applications SET status='declined' WHERE id=20")
	twenty, err := service.Summary(t.Context(), Week)
	if err != nil || twenty.Feedback == nil {
		t.Fatalf("20 个结案：%+v %v", twenty.Feedback, err)
	}
	feedback := twenty.Feedback
	if feedback.Closed != 20 || feedback.Interviewed.Scored != 8 || feedback.NoReply.Scored != 12 ||
		*feedback.Interviewed.Average != 84 || *feedback.NoReply.Average != 70 || *feedback.SuggestedThreshold != 77 ||
		feedback.Interviewed.Bins[8].Count != 8 || feedback.NoReply.Bins[7].Count != 12 || twenty.Threshold != 70 {
		t.Fatalf("结案回流数据：%+v", feedback)
	}
	if _, err := db.GetSetting(t.Context(), ThresholdKey); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("只读取报告不应存过线分：%v", err)
	}
	for _, v := range []int{-1, 101} {
		if err := service.SetThreshold(t.Context(), v); err == nil {
			t.Fatalf("接受了无效过线分 %d", v)
		}
	}
	if err := service.SetThreshold(t.Context(), *feedback.SuggestedThreshold); err != nil {
		t.Fatal(err)
	}
	after, err := service.Summary(t.Context(), All)
	if err != nil || after.Threshold != 77 || after.Funnel[1].Count != 8 {
		t.Fatalf("点击过线分后：%+v %v", after, err)
	}
	weights, err := db.GetSetting(t.Context(), "rank.weights")
	if err != nil || string(weights) != `{"示例":42}` {
		t.Fatalf("不应改动打分权重：%s %v", weights, err)
	}
	raw, err := json.Marshal(feedback)
	if err != nil {
		t.Fatal(fmt.Errorf("回流 JSON：%w", err))
	}
	t.Logf("evidence feedback %s", raw)
}
