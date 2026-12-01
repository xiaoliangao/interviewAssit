package ability

import (
	"testing"
	"time"

	"cv/internal/store/sqlitegen"
)

func TestAbilityPriorityMentionsAndInterviewWeight(t *testing.T) {
	db, now := abilityTestDB(t)
	execTestSQL(t, db, `INSERT INTO companies (id,name,updated_at) VALUES (1,'示例公司',0);
		INSERT INTO jobs (id,platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at,jd_fields)
		VALUES (1,'manual','1',1,'平台开发','a',0,0,0,'{"skills":["Go"]}'),
		       (2,'manual','2',1,'平台开发','a',0,0,0,'{"skills":["Golang"]}'),
		       (3,'manual','3',1,'业务开发','b',0,0,0,'{"skills":["Go"]}');
		INSERT INTO applications (id,job_id,target_id,channel,status,applied_at,created_at,updated_at)
		VALUES (1,1,1,'manual','applied',?1,0,0),(2,2,1,'manual','applied',?1,0,0),(3,3,1,'manual','applied',?1,0,0);
		INSERT INTO interviews (id,application_id,kind,scheduled_at,ended_at,created_at,updated_at)
		VALUES (1,1,'real',?2,NULL,0,0),(2,3,'real',?3,NULL,0,0),(3,2,'real',?1,?1,0,0);
		INSERT INTO agenda_items (kind,title,starts_at,application_id,interview_id,created_at,updated_at)
		VALUES ('interview','重复日程',?2,1,1,0,0),('interview','已结束日程',?1,2,3,0,0);
		INSERT INTO questions (id,company_id,role,kind,text,origin,last_seen_at,created_at,updated_at)
		VALUES (1,1,'平台开发','basics','如何排查 Go 并发问题？','mianjing',0,0,0),
		       (2,1,'业务开发','basics','如何在 Go 中处理超时？','mianjing',0,0,0),
		       (3,1,'平台开发','basics','Go 答疑题','qa',0,0,0),
		       (4,1,'平台开发','basics','Go 手工题','manual',0,0,0);
		INSERT INTO mianjing (id,company_id,role,url,site,summary,created_at,published_at,origin,application_id)
		VALUES (1,1,'平台开发','sample:1','test','示例',?1,NULL,'public',NULL),
		       (2,1,'平台开发','sample:2','test','示例',?1,NULL,'personal',2),
		       (3,1,'业务开发','sample:3','test','示例',?1,NULL,'public',NULL),
		       (4,1,'业务开发','sample:4','test','示例',?1,NULL,'public',NULL),
		       (5,1,'平台开发','sample:5','test','示例',?1,?4,'public',NULL);
		INSERT INTO question_sources VALUES (1,1),(1,1),(1,2),(2,3),(2,4),(3,1),(4,1),(1,5) ON CONFLICT DO NOTHING;`,
		now.UnixMilli(), now.Add(84*time.Hour).UnixMilli(), now.Add(8*24*time.Hour).UnixMilli(), now.AddDate(0, 0, -181).UnixMilli())
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }})
	requireOK(t, err)
	t.Cleanup(s.Close)
	id := confirmAbility(t, s, 1, "go")
	list, err := s.List(t.Context(), 1)
	requireOK(t, err)
	item := list.Groups[2].Items[0]
	if item.SkillID != id || item.Mentions != 4 || item.Priority != 5 || item.AppliedJobs != 2 {
		t.Fatalf("缺少证据组的需求统计 = %+v", item)
	}
	var stats targetDemand
	requireOK(t, s.readAssessment(t.Context(), 1, func(q *sqlitegen.Queries, target assessmentTarget) error {
		var err error
		stats, err = readDemand(t.Context(), q, 1, target, now)
		return err
	}))
	for _, test := range []struct {
		grade string
		group int
		want  float64
	}{{"C", 0, 5}, {"D", 0, 10}, {"B", 1, 0}} {
		item.Grade = &test.grade
		fillPriority(&item, stats, "go")
		if item.Priority != test.want || groupsFor([]Item{item})[test.group].Count != 1 {
			t.Errorf("%s 的优先级或分组错误：%+v", test.grade, item)
		}
	}
	for _, test := range []struct {
		hours time.Duration
		want  float64
	}{{-1, 1}, {0, 2}, {84, 1.5}, {168, 1}, {192, 1}} {
		if got := interviewWeight(now, now.Add(test.hours*time.Hour).UnixMilli()); got != test.want {
			t.Errorf("%d 小时的权重 = %v，期望 %v", test.hours, got, test.want)
		}
	}
}
