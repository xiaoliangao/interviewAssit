package interview

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store"
)

func TestFixedPracticeSetPinsDirectionsAndReviewsOnlyAskedQuestions(t *testing.T) {
	ctx := t.Context()
	search := &fakeSearch{}
	h := makeHarness(t, func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.Task != llm.TaskDebrief {
			t.Fatalf("固定题意外调用模型：%s", req.Call.Task)
		}
		input := req.Call.Messages[0].Parts[0].Text
		if !strings.Contains(input, "E07") || strings.Contains(input, "E05") {
			t.Fatalf("复盘未沿用开场方向母版：%s", input)
		}
		return modelJSON(`{"experiences":[],"facts":[],"questions":[
			{"index":0,"gap":"","weak":false,"answer_verdict":"correct","answer_quote":"验证取消"},
			{"index":3,"gap":"","weak":false,"answer_verdict":"correct","answer_quote":"验证取消"},
			{"index":4,"gap":"","weak":false,"answer_verdict":"correct","answer_quote":"验证取消"}]}`), nil
	}, search)
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `
INSERT INTO resume_versions (id,target_id,kind,title,content,created_at,updated_at)
VALUES (2,2,'master','主简历','{"schema":1,"claim_ids":[7]}',1,1);`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	abilities, err := ability.New(ability.Deps{DB: h.db})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(abilities.Close)
	refs := make(map[int64]*AbilityQuestionRef)
	for _, id := range []int64{1, 2} {
		var preset ability.CatalogSkill
		for _, item := range ability.Catalog() {
			if item.Key == "go" {
				preset = item
			}
		}
		draft, err := abilities.SaveDraft(ctx, ability.SaveDraftRequest{TargetID: id, Items: []ability.DraftItem{
			{Key: preset.Key, Name: preset.Name, Aliases: preset.Aliases, Criteria: preset.Criteria},
		}})
		if err != nil {
			t.Fatal(err)
		}
		confirmed, err := abilities.ConfirmDraft(ctx, ability.ConfirmDraftRequest{TargetID: id, Revision: draft.Revision, ItemKeys: []string{"go"}})
		if err != nil {
			t.Fatal(err)
		}
		refs[id] = &AbilityQuestionRef{TargetID: id, SkillID: confirmed.SkillIDs[0], RubricVersion: 1}
	}
	questions := []PracticeSetQuestion{
		{Text: "如何取消 Go 任务？", FollowUps: []string{"怎样用测试验证取消？"}, Ability: refs[1]},
		{Text: "怎样限制并发数？", Ability: refs[2]},
		{Text: "怎样处理工作池错误？", Ability: refs[1]},
	}
	id, err := h.service.PracticeSet(ctx, 2, questions, followup.MockOptions{Mode: "voice", MaxMinutes: 20, MaxFollowUps: 1})
	if err != nil {
		t.Fatal(err)
	}
	if err := profile.New(profile.Deps{DB: h.db}).SetCurrentTarget(ctx, 1); err != nil {
		t.Fatal(err)
	}
	var spoken []string
	var emit = func(sentence followup.Sentence) error {
		spoken = append(spoken, sentence.Text)
		return nil
	}
	for _, answer := range []string{"", "验证取消", "运行超时测试", "限制工作池大小"} {
		if turn, err := h.service.Turn(ctx, id, followup.Answer{Text: answer}, emit); err != nil || turn.Done {
			t.Fatalf("固定题未完成时提前停止：%+v %v", turn, err)
		}
	}
	want := []string{questions[0].Text, questions[0].FollowUps[0], questions[1].Text, questions[2].Text}
	if !slices.Equal(spoken, want) || len(search.queries) != 0 {
		t.Fatalf("提问超出固定题单或触发外部找题：%q %v", spoken, search.queries)
	}
	h.now.Add((20 * time.Minute).Milliseconds())
	last, err := h.service.Turn(ctx, id, followup.Answer{}, emit)
	if err != nil || !last.Done || last.Reason != "time_limit" {
		t.Fatalf("限时结果 = %+v，错误 = %v", last, err)
	}
	if err := h.service.End(ctx, id, last.Reason); err != nil {
		t.Fatal(err)
	}
	requireTask(t, h)
	row, err := h.service.row(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	state, err := mock(row)
	if err != nil || state.TargetID != 2 || state.Source.TargetID != 2 || state.Options.Mode != "text" ||
		len(state.Visits) != len(want) || state.Visits[1].Action != "followup" {
		t.Fatalf("固定题单元数据 = %+v，错误 = %v", state, err)
	}
	review, err := h.service.Review(ctx, id)
	if err != nil || review == nil || len(review.Questions) != len(want) {
		t.Fatalf("复盘题单 = %+v，错误 = %v", review, err)
	}
	for i, target := range []int64{1, 1, 2, 1} {
		got := review.Questions[i]
		if got.Question != want[i] || got.Ability == nil || *got.Ability != *refs[target] {
			t.Fatalf("复盘第 %d 题或归属错误：%+v", i, got)
		}
	}
	if review.Questions[0].AnswerVerdict != "correct" || review.Questions[3].Answer != "" ||
		review.Questions[3].AnswerVerdict != "unassessed" {
		t.Fatalf("答题与超时未答的判定错误：%+v", review.Questions)
	}
}
