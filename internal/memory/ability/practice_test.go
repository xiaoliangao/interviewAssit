package ability

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/followup"
)

type practiceRecorder struct {
	targetID int64
	items    []PracticeSetQuestion
	options  followup.MockOptions
}

func (r *practiceRecorder) PracticeSet(_ context.Context, targetID int64, items []PracticeSetQuestion, opts followup.MockOptions) (int64, error) {
	r.targetID, r.items, r.options = targetID, items, opts
	return 42, nil
}

func TestAbilityPracticeSuggestionsAndDocument(t *testing.T) {
	db, now := abilityTestDB(t)
	ctx := t.Context()
	starter := &practiceRecorder{}
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }, Interview: starter,
		Registry: practiceRegistry{"name": "金丝雀甲", "phone": "199 0000 0001", "custom_private_value": "金丝雀自定义值"}})
	requireOK(t, err)
	t.Cleanup(s.Close)
	skill := confirmAbility(t, s, 1, "go")
	execTestSQL(t, db, `INSERT INTO questions (id,kind,text,origin,last_seen_at,created_at,updated_at) VALUES
		(1,'basics','Go 怎样取消任务？金丝雀甲 199 0000 0001 金丝雀自定义值','manual',0,0,0),
		(2,'coding','Go 怎样验证工作池退出？','manual',0,0,0),
		(3,'coding','Go 怎样保证错误能传出？','qa',0,0,0)`)
	detail, err := s.Detail(ctx, 1, skill)
	requireOK(t, err)
	if len(detail.Suggestions) != 3 || len(detail.Suggestions[0].Questions) != 3 {
		t.Fatalf("建议及题目数量 = %+v", detail.Suggestions)
	}
	for _, suggestion := range detail.Suggestions {
		if suggestion.Grade != "B" || suggestion.Criterion != detail.NextCriterion {
			t.Fatalf("缺少目标准则：%+v", suggestion)
		}
	}
	for _, question := range detail.Suggestions[0].Questions {
		if strings.Contains(question.Text, "金丝雀甲") || strings.Contains(question.Text, "199 0000 0001") || strings.Contains(question.Text, "金丝雀自定义值") {
			t.Fatal("题面包含登记值")
		}
	}
	doc := detail.Suggestions[2]
	url, err := s.ResolveDocument(ctx, 1, skill, doc.DocKey)
	requireOK(t, err)
	local, _ := LookupDocument(doc.DocKey)
	if url != local.URL || detail.Suggestions[1].Deliverable == "" || detail.Suggestions[1].Verification == "" {
		t.Fatal("文档地址与内置目录不同，或项目缺少产物和验证")
	}
	if _, err := s.ResolveDocument(ctx, 1, skill, "sql-guide"); err == nil {
		t.Fatal("已接受该能力建议之外的文档键")
	}
	after, err := s.Detail(ctx, 1, skill)
	requireOK(t, err)
	if after.Item.Grade != nil || !reflect.DeepEqual(detail.History, after.History) {
		t.Fatal("打开文档改变了能力评级")
	}
	practice := detail.Suggestions[0]
	started, err := s.Practice(ctx, 1, skill, practice.ID)
	requireOK(t, err)
	if started.InterviewID != 42 || starter.targetID != 1 || !reflect.DeepEqual(starter.items, practice.Questions) {
		t.Fatalf("练习开场题单 = %+v", starter)
	}
	execTestSQL(t, db, "DELETE FROM questions WHERE id = 1")
	if _, err := s.Practice(ctx, 1, skill, practice.ID); err == nil {
		t.Fatal("旧建议题目已撤回时仍能开场")
	}
}

func TestAbilityBaselineRotatesDirectionsAndFallsBack(t *testing.T) {
	ctx := t.Context()
	db, now := abilityTestDB(t)
	execTestSQL(t, db, `INSERT INTO targets (id,name,job_type,created_at,updated_at)
		VALUES (3,'示例方向三','intern',0,0),(4,'示例方向四','intern',0,0);
		INSERT INTO companies (id,name,updated_at) VALUES (1,'示例公司',0);
		INSERT INTO jobs (id,platform,external_id,company_id,title,dedupe_key,fetched_at,created_at,updated_at)
		VALUES (1,'manual','1',1,'岗位一','a',0,0,0),(2,'manual','2',1,'岗位二','b',0,0,0);
		INSERT INTO applications (job_id,target_id,channel,status,applied_at,created_at,updated_at)
		VALUES (1,1,'manual','applied',?1,0,0),(1,2,'manual','applied',?1,0,0),
		       (1,3,'manual','applied',?1,0,0),(2,3,'manual','applied',?1,0,0),
		       (1,4,'manual','applied',?1,0,0),(2,4,'manual','greeted',?1,0,0)`, now.UnixMilli())
	starter := &practiceRecorder{}
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }, Interview: starter})
	requireOK(t, err)
	t.Cleanup(s.Close)
	for targetID := int64(1); targetID <= 4; targetID++ {
		first := confirmAbility(t, s, targetID, "go")
		draft, err := s.GetDraft(ctx, targetID)
		requireOK(t, err)
		item := Catalog()[1]
		second := saveAndConfirm(t, s, targetID, draft.Revision, DraftItem{
			Key: item.Key, Name: item.Name, Aliases: item.Aliases, Criteria: item.Criteria,
		})
		if first == second.SkillIDs[0] {
			t.Fatal("方向内两项能力重用了编号")
		}
	}
	preview, err := s.Baseline(ctx, 4, false)
	requireOK(t, err)
	var directions []int64
	for _, question := range preview.Questions {
		directions = append(directions, question.Ability.TargetID)
	}
	if preview.InterviewID != 0 || starter.targetID != 0 || !slices.Equal(directions, []int64{3, 1, 2, 3, 1, 2}) {
		t.Fatalf("摸底预览未按投递排序轮换：%v", directions)
	}
	started, err := s.Baseline(ctx, 4, true)
	requireOK(t, err)
	if started.InterviewID != 42 || starter.targetID != 4 || starter.options.MaxMinutes != 20 ||
		!reflect.DeepEqual(started.Questions, preview.Questions) {
		t.Fatalf("摸底开场 = %+v, %+v", started, starter)
	}
	execTestSQL(t, db, "DELETE FROM applications")
	fallback, err := s.Baseline(ctx, 2, false)
	requireOK(t, err)
	if len(fallback.Questions) != 2 {
		t.Fatalf("无投递的摸底题数 = %d", len(fallback.Questions))
	}
	for _, question := range fallback.Questions {
		if question.Ability.TargetID != 2 || question.LibraryID != 0 {
			t.Fatalf("无投递的归属或来源错误：%+v", question)
		}
	}
}
