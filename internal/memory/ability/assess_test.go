package ability

import (
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func gradingJSON(t *testing.T, states map[string]modelGradeCheck) string {
	t.Helper()
	var checks []modelGradeCheck
	for _, grade := range grades {
		check, ok := states[grade]
		if !ok {
			check = modelGradeCheck{State: "unknown", Refs: []modelGradeRef{}}
		}
		check.Grade = grade
		checks = append(checks, check)
	}
	data, err := json.Marshal(struct {
		Checks []modelGradeCheck `json:"checks"`
	}{checks})
	requireOK(t, err)
	return string(data)
}

func passRef(id, quote string) modelGradeCheck {
	return modelGradeCheck{State: "pass", Refs: []modelGradeRef{{ID: id, Quote: quote}}}
}

func TestAbilityGradeEvidenceCeiling(t *testing.T) {
	const quote = "我用 MQ 消费后提交偏移量"
	for _, test := range []struct {
		name, kind string
		ref        modelGradeRef
		alsoC      bool
		grade      string
	}{
		{"经历声明", evidenceClaim, modelGradeRef{"V1", quote}, true, "C"},
		{"README及附件", evidenceProject, modelGradeRef{"V1", quote}, true, "C"},
		{"真实速记", evidenceReal, modelGradeRef{"V1", quote}, true, "C"},
		{"旧模拟", evidenceMock, modelGradeRef{"V1", quote}, false, ""},
		{"仅答弱信息", evidenceRealGap, modelGradeRef{"V1", quote}, true, ""},
		{"强源码", evidenceCode, modelGradeRef{"V1", quote}, false, "A"},
		{"正确模拟", evidenceCorrect, modelGradeRef{"V1", quote}, false, "A"},
		{"引用编号伪造", evidenceCorrect, modelGradeRef{"V99", quote}, false, ""},
		{"引用内容伪造", evidenceCorrect, modelGradeRef{"V1", "我用 MQ 发送后提交偏移量"}, false, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			c := evidenceCandidate{ref: EvidenceRef{Kind: test.kind, ID: 7}, text: quote}
			c.fingerprint()
			m := map[string]modelGradeCheck{"A": {State: "pass", Refs: []modelGradeRef{test.ref}}}
			if test.alsoC {
				m["C"] = passRef("V1", quote)
			}
			input := assessmentInput{Evidence: []assessmentFragment{{ID: "V1", Evidence: quote, raw: quote, source: c}}}
			_, grade, err := validateAssessment([]byte(gradingJSON(t, m)), input)
			requireOK(t, err)
			if grade != test.grade {
				t.Fatalf("通过档位 = %q，期望 %q", grade, test.grade)
			}
		})
	}
}

func confirmAbility(t *testing.T, s *Service, targetID int64, key string) int64 {
	t.Helper()
	for _, preset := range Catalog() {
		if preset.Key == key {
			res := saveAndConfirm(t, s, targetID, 0, DraftItem{Key: key, Name: preset.Name, Aliases: preset.Aliases, Criteria: preset.Criteria})
			return res.SkillIDs[0]
		}
	}
	t.Fatalf("内置能力不存在：%s", key)
	return 0
}

func seedAssessmentClaim(t *testing.T, db *store.DB, text string) {
	t.Helper()
	execTestSQL(t, db, `INSERT INTO experiences (id, kind, title, created_at, updated_at) VALUES (1, 'project', '演示项目', 1, 1);
		INSERT INTO claims (id, code, experience_id, text, status, created_at, updated_at) VALUES (1, 'E01', 1, ?1, 'confirmed', 1, 1)`, text)
	db.Notify(store.Change{Table: "claims", ID: 1})
}

func TestAbilityAssessmentPrivacyCorrectionAndWithdrawal(t *testing.T) {
	ctx := t.Context()
	db, now := abilityTestDB(t)
	const quote = "MQ 消费后核验偏移量"
	var sent string
	raw := gradingJSON(t, map[string]modelGradeCheck{"C": passRef("V1", quote)})
	model := faux.New(faux.Step{Check: func(req llm.ProviderRequest) error {
		if len(req.Tools) != 0 || len(req.Messages) != 1 || req.AboutYou != "" {
			return errors.New("能力评级带上了不必要的资料")
		}
		sent = req.Messages[0].Parts[0].Text
		return nil
	}, Deltas: []string{raw}})
	s, queue, caller := modelTestService(t, db, now, model)
	t.Cleanup(s.Close)
	requireOK(t, caller.Settings().SetTask(ctx, llm.TaskAssessment, llm.TaskRoute{Model: llm.ModelRef{Provider: "faux", Model: "assessment"}}))
	claim := "  金丝雀甲（199 0000 0001，canary@example.invalid）在 https://github.com/account/repo 验证：" + quote + "。"
	seedAssessmentClaim(t, db, claim)
	id := confirmAbility(t, s, 1, "message-queue")
	other := confirmAbility(t, s, 2, "sql")

	ran, err := queue.RunOne(ctx)
	requireOK(t, err)
	if !ran || sent == "" || !strings.Contains(sent, quote) {
		t.Fatal("确认后的命中证据没有进入评估")
	}
	for _, secret := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "github.com", "account/repo"} {
		if strings.Contains(sent, secret) {
			t.Fatal("评级输入包含明文身份或私有路径")
		}
	}
	detail, err := s.Detail(ctx, 1, id)
	requireOK(t, err)
	if detail.Item.Grade == nil || *detail.Item.Grade != "C" || len(detail.CurrentRefs) != 1 || !detail.CurrentRefs[0].CanOpen {
		t.Fatalf("现行评级和引用 = %+v", detail)
	}
	ref := detail.CurrentRefs[0].EvidenceRef
	if claim[ref.Offset:ref.Offset+ref.Length] != quote {
		t.Fatal("脱敏后引用未定位到原文")
	}
	otherDetail, err := s.Detail(ctx, 2, other)
	requireOK(t, err)
	if otherDetail.Item.Grade != nil || otherDetail.Item.AssessmentState != "missing" {
		t.Fatal("无有效证据应返回空档")
	}

	execTestSQL(t, db, "UPDATE claims SET text = ?, updated_at = 2 WHERE id = 1", claim)
	db.Notify(store.Change{Table: "claims", ID: 1})
	ran, err = queue.RunOne(ctx)
	requireOK(t, err)
	if ran || len(model.Requests()) != 1 {
		t.Fatal("相同内容重写排了新模型任务")
	}
	b := "B"
	if _, err := s.CorrectGrade(ctx, CorrectGradeRequest{TargetID: 1, SkillID: id, EvalEpoch: detail.EvalEpoch,
		Grade: &b, Refs: []EvidenceRef{ref}}); err == nil {
		t.Fatal("手动纠正绕过 A/B 强证据闸门")
	}
	d := "D"
	corrected, err := s.CorrectGrade(ctx, CorrectGradeRequest{TargetID: 1, SkillID: id, EvalEpoch: detail.EvalEpoch,
		Grade: &d, Refs: []EvidenceRef{ref}, AddToEval: true})
	requireOK(t, err)
	if corrected.EvalEpoch != detail.EvalEpoch+1 || !corrected.EvalAdded {
		t.Fatal("纠正没有递增代次或提交评测样例")
	}
	count, err := s.AssessmentSampleCount(ctx)
	requireOK(t, err)
	if count != 1 {
		t.Fatalf("评测样例数 = %d", count)
	}
	dir := filepath.Join(db.Layout.Evals, "assessment")
	files, err := os.ReadDir(dir)
	requireOK(t, err)
	sample, err := os.ReadFile(filepath.Join(dir, files[0].Name()))
	requireOK(t, err)
	for _, secret := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "github.com", "account/repo"} {
		if strings.Contains(string(sample), secret) {
			t.Fatal("本机评测样例包含未脱敏原文")
		}
	}
	execTestSQL(t, db, "DELETE FROM claims WHERE id = 1")
	withdrawn, err := s.Detail(ctx, 1, id)
	requireOK(t, err)
	if withdrawn.Item.Grade != nil || len(withdrawn.History) != 2 || withdrawn.History[0].Refs[0].CanOpen ||
		withdrawn.History[0].Refs[0].Label != "依据已移除" {
		t.Fatalf("未收到通知时仍须即时撤回失效引用：%+v", withdrawn)
	}
	db.Notify(store.Change{Table: "claims", ID: 1})
	ran, err = queue.RunOne(ctx)
	requireOK(t, err)
	if ran {
		t.Fatal("无有效证据仍调用模型")
	}
	after, err := s.Detail(ctx, 1, id)
	requireOK(t, err)
	if after.Item.Grade != nil || after.EvalEpoch != corrected.EvalEpoch+1 {
		t.Fatal("撤回后的新代次没有保持空档")
	}
}

func TestAbilityAssessmentPublishesCommittedGrade(t *testing.T) {
	ctx := t.Context()
	db, now := abilityTestDB(t)
	const answer = "用 Go 的 context 取消任务"
	model := faux.New(faux.Step{Deltas: []string{gradingJSON(t, map[string]modelGradeCheck{"B": passRef("V1", answer)})}})
	s, queue, caller := modelTestService(t, db, now, model)
	t.Cleanup(s.Close)
	requireOK(t, caller.Settings().SetTask(ctx, llm.TaskAssessment, llm.TaskRoute{Model: llm.ModelRef{Provider: "faux", Model: "assessment"}}))
	execTestSQL(t, db, `INSERT INTO interviews (kind, mode, meta, review, ended_at, created_at, updated_at)
		VALUES ('mock', 'text', '{"target_id":1}', json_object('questions', json_array(json_object(
		'index', 0, 'turn', 1, 'question', 'Go 怎么取消任务？', 'answer', ?1,
		'answer_verdict', 'correct', 'answer_quote', ?1))), 2, 1, 2)`, answer)
	id := confirmAbility(t, s, 1, "go")
	requireOK(t, s.Reconcile(ctx))
	pending, err := s.Detail(ctx, 1, id)
	requireOK(t, err)
	if pending.Item.AssessmentState != "pending" || len(pending.History) != 0 {
		t.Fatalf("提交前详情应为待评估且无历史：%+v", pending)
	}

	seen := make(map[string]int)
	off := db.Subscribe(func(change store.Change) {
		if change.Table != "skill_grades" && change.Table != "target_skills" {
			return
		}
		seen[change.Table]++
		if (change.Table == "skill_grades" && change.ID != id) || (change.Table == "target_skills" && change.ID != 1) {
			t.Errorf("变更通知编号不符：%+v", change)
		}
		list, err := s.List(ctx, 1)
		if err != nil || len(list.Groups) != 3 {
			t.Errorf("收到 %s 通知后读取能力列表：%+v，%v", change.Table, list, err)
			return
		}
		detail, err := s.Detail(ctx, 1, id)
		strength := list.Groups[1].Items
		if err != nil || len(strength) != 1 || strength[0].SkillID != id || strength[0].Grade == nil || *strength[0].Grade != "B" ||
			detail.Item.Grade == nil || *detail.Item.Grade != "B" || detail.Item.AssessmentState != "graded" || len(detail.History) != 1 {
			t.Errorf("收到 %s 通知后，列表和详情应同为 B 档且有一条历史：%+v / %+v，%v", change.Table, list.Groups, detail, err)
		}
	})
	defer off()
	ran, err := queue.RunOne(ctx)
	requireOK(t, err)
	if !ran || seen["skill_grades"] != 1 || seen["target_skills"] != 1 {
		t.Fatalf("评估提交后应各发一次通知，实际 %v", seen)
	}
}

func TestAbilityAssessmentRejectsStaleWrite(t *testing.T) {
	ctx := t.Context()
	db, now := abilityTestDB(t)
	entered, leave := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-leave:
		default:
			close(leave)
		}
	}()
	const oldQuote = "MQ 使用偏移量去重"
	model := faux.New(faux.Step{Check: func(llm.ProviderRequest) error { close(entered); return nil },
		Wait: leave, Deltas: []string{gradingJSON(t, map[string]modelGradeCheck{"C": passRef("V1", oldQuote)})}})
	s, queue, caller := modelTestService(t, db, now, model)
	t.Cleanup(s.Close)
	requireOK(t, caller.Settings().SetTask(ctx, llm.TaskAssessment, llm.TaskRoute{Model: llm.ModelRef{Provider: "faux", Model: "assessment"}}))
	seedAssessmentClaim(t, db, oldQuote)
	id := confirmAbility(t, s, 1, "message-queue")
	result := make(chan error, 1)
	go func() {
		_, err := queue.RunOne(ctx)
		result <- err
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("能力任务没有开始")
	}
	execTestSQL(t, db, "UPDATE claims SET text = 'MQ 使用另一个实现' WHERE id = 1")
	db.Notify(store.Change{Table: "claims", ID: 1})
	requireOK(t, s.Reconcile(ctx))
	close(leave)
	requireOK(t, <-result)

	detail, err := s.Detail(ctx, 1, id)
	requireOK(t, err)
	if detail.EvalEpoch != 2 || detail.Item.Grade != nil || len(detail.History) != 0 {
		t.Fatalf("旧代次结果不应写入：%+v", detail)
	}
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		var count int
		err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE kind = 'ability.evaluate'").Scan(&count)
		if err == nil && count != 2 {
			t.Fatalf("每个实质快照应只有一个任务，实际 %d", count)
		}
		return err
	}))
}

func TestAbilityScopedInterviewEvidence(t *testing.T) {
	db, now := abilityTestDB(t)
	ctx := t.Context()
	execTestSQL(t, db, `INSERT INTO companies (id, name, updated_at) VALUES (1, '示例公司', 1);
		INSERT INTO jobs (id, platform, external_id, company_id, title, dedupe_key, fetched_at, created_at, updated_at)
		VALUES (1, 'manual', 'example', 1, '示例岗位', 'example', 1, 1, 1);
		INSERT INTO applications (id, job_id, target_id, channel, status, created_at, updated_at) VALUES (1, 1, 1, 'manual', 'applied', 1, 1);
		INSERT INTO interviews (id, application_id, kind, review, recap, meta, ended_at, created_at, updated_at) VALUES
		 (1, 1, 'mock', '{"questions":[{"index":0,"turn":1,"question":"MQ 如何订阅？","answer":"订阅后提交偏移量","answer_verdict":"correct","answer_quote":"提交偏移量"}]}', NULL, NULL, 2, 1, 2),
		 (2, 1, 'real', NULL, '{"asked":["MQ 如何订阅？"],"answers":[{"asked_index":0,"answer":"先建消费组"}],"revealed":"用 SQL"}', NULL, NULL, 1, 2),
		 (3, NULL, 'mock', '{"questions":[{"index":0,"turn":1,"question":"MQ 怎么订阅？","answer":"演示答案"}]}', NULL, '{"target_id":2}', 2, 1, 2),
		 (4, NULL, 'mock', '{"questions":[{"index":0,"turn":1,"question":"MQ 怎么订阅？","answer":"没有结束"}]}', NULL, '{"target_id":1}', NULL, 1, 2),
		 (5, 1, 'mock', '{"questions":[{"index":0,"turn":1,"question":"MQ 怎么订阅？","answer":"没有这句话","answer_verdict":"correct","answer_quote":"编造的摘录"}]}', NULL, NULL, 2, 1, 2)`)
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }})
	requireOK(t, err)
	t.Cleanup(s.Close)
	confirmAbility(t, s, 1, "message-queue")
	confirmAbility(t, s, 2, "message-queue")

	for _, test := range []struct {
		target int64
		want   map[int64]string
	}{
		{1, map[int64]string{1: evidenceCorrect, 2: evidenceReal, 5: evidenceMock}},
		{2, map[int64]string{3: evidenceMock}},
	} {
		err := s.readAssessment(ctx, test.target, func(_ *sqlitegen.Queries, data assessmentTarget) error {
			snapshot := data.snapshot(data.skills[0])
			if len(snapshot.candidates) != len(test.want) {
				t.Fatalf("方向 %d 的证据数量不符", test.target)
			}
			for _, c := range snapshot.candidates {
				if test.want[c.ref.ID] != c.ref.Kind {
					t.Fatalf("跨方向、未结束或未经核对的证据被采用：%+v", c.ref)
				}
			}
			return nil
		})
		requireOK(t, err)
	}
}
