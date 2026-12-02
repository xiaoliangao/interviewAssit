package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func TestGreetingCitations(t *testing.T) {
	const specific = "您好，我给企业文档做过混合检索和重排，想聊聊团队的检索优化。"
	const generic = "您好，我对贵公司的岗位很感兴趣，希望参与检索优化工作。"
	used := []string{"E05"}
	long := strings.Repeat("，希望能和您聊聊这个岗位", 10)
	lessSpecific := "您好，我参与过混合检索" + long
	moreSpecific := strings.TrimSuffix(specific, "。") + long
	for _, tc := range []struct {
		name                 string
		replies              []greetingOutput
		status, reason, kept string
	}{
		{"空话改为有据", []greetingOutput{{generic, []string{}}, {specific, used}}, "draft", "", specific},
		{"填了编号仍是空话", []greetingOutput{{generic, used}, {generic, used}}, "needs_edit", "没有用上你的经历", generic},
		{"没有引用的具体稿优于空话", []greetingOutput{{specific, []string{}}, {generic, []string{}}}, "needs_edit", "没有用上你的经历", specific},
		{"越界编号", []greetingOutput{{specific, []string{"E05", "E99"}}, {specific, []string{"E99"}}}, "needs_edit", "E99", specific},
		{"数字只看引用", []greetingOutput{{"我用混合检索处理了80份文档，期待交流。", used}, {generic, used}}, "needs_edit", "80", "我用混合检索处理了80份文档，期待交流。"},
		{"第二稿只剩超长可再压缩", []greetingOutput{{generic, []string{}}, {moreSpecific, used}, {specific, used}}, "draft", "", specific},
		{"两稿超长第三稿合格", []greetingOutput{{lessSpecific, used}, {moreSpecific, used}, {specific, used}}, "draft", "", specific},
		{"三稿超长保留最具体稿", []greetingOutput{{lessSpecific, used}, {moreSpecific, used}, {lessSpecific, used}}, "needs_edit", "90 字", moreSpecific},
		{"第二稿还含新数字就停止", []greetingOutput{{lessSpecific, used}, {moreSpecific + "共处理999份。", used}}, "needs_edit", "999", moreSpecific + "共处理999份。"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			h := testHarness(t, apply.LevelDraft, apply.LevelDraft)
			if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
				_, err := tx.ExecContext(ctx, `UPDATE claims SET text='为企业文档实现混合检索和 Reranker' WHERE code='E05';
INSERT INTO claims (code,experience_id,text,status,created_at,updated_at) VALUES ('E06',1,'汇总80份运维记录','confirmed',1,1);
UPDATE jobs SET jd_text='优化 RAG 检索链路，调试 Agent 工具' WHERE id=1`)
				return nil, err
			}); err != nil {
				t.Fatal(err)
			}
			calls := 0
			h.s.deps.Caller = callerFunc(func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
				parts := req.Call.Messages[0].Parts
				if req.Call.PromptVersion != "outreach.greet.v4" || !strings.Contains(parts[0].Text, "E06") {
					t.Fatal("候选请求不符")
				}
				if calls >= len(tc.replies) {
					t.Fatal("额外的修订请求")
				}
				if calls > 0 {
					if len(parts) != 3 || !strings.Contains(parts[2].Text, tc.replies[calls-1].Text) || !strings.Contains(parts[2].Text, "previous_claim_codes") {
						t.Fatal("修订缺少上一稿或引用")
					}
				}
				value := tc.replies[calls]
				calls++
				raw, err := json.Marshal(greetingBatch{[]greetingOutput{value}})
				return llmcall.Result{JSON: raw}, err
			})
			d := h.result(t, h.request(t, jobItem(1))).Drafts[0]
			if calls != len(tc.replies) || d.Status != tc.status || d.Text != tc.kept || !strings.Contains(d.Reason, tc.reason) || slices.Contains(d.ClaimCodes, "E99") {
				t.Fatalf("调用 %d 次，草稿 %+v", calls, d)
			}
			var stored savedDraft
			if err := h.s.load(ctx, draftKey(d.ID), &stored); err != nil || stored.ClaimSource != "confirmed" || !slices.Equal(stored.CandidateClaimCodes, []string{"E05", "E06"}) {
				t.Fatalf("候选来源 %+v，%v", stored, err)
			}
			if tc.status == "draft" && !slices.Equal(d.ClaimCodes, used) {
				t.Fatalf("实际引用 %v", d.ClaimCodes)
			}
		})
	}
}

func TestClaimCodes(t *testing.T) {
	h := testHarness(t, apply.LevelDraft, apply.LevelDraft)
	ctx := t.Context()
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO resume_versions (id,target_id,kind,title,content,created_at,updated_at) VALUES (9,1,'master','方向母版','{"schema":1,"claim_ids":[3,2,4]}',1,1);
INSERT INTO claims(id,code,experience_id,text,status,created_at,updated_at) VALUES (2,'E02',1,'拆分文档','confirmed',1,1),(3,'E03',1,'重排查询结果','confirmed',1,1),(4,'E04',1,'核查引用','pending',1,1)`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name    string
		scoreAt int
		detail  string
		source  string
		want    []string
	}{
		{"无分数", 0, "", "confirmed", []string{"E03", "E02"}},
		{"过期分数", 8, `{"claims":["E05"]}`, "confirmed", []string{"E03", "E02"}},
		{"同一时刻", 9, `{"claims":["E05"]}`, "confirmed", []string{"E03", "E02"}},
		{"当前分数", 10, `{"claims":["E05"]}`, "score", []string{"E05"}},
		{"摘要分数缺引用", 11, `{"claims":[]}`, "confirmed", []string{"E03", "E02"}},
		{"引用已撤回", 12, `{"claims":["E04"]}`, "confirmed", []string{"E03", "E02"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.scoreAt > 0 {
				if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
					_, err := tx.ExecContext(ctx, `INSERT INTO job_scores(job_id,target_id,resume_score,target_score,detail,model,prompt_version,created_at) VALUES(1,1,50,50,?,'fake','test',?)`, tc.detail, tc.scoreAt)
					return nil, err
				}); err != nil {
					t.Fatal(err)
				}
			}
			d := savedDraft{Draft: Draft{GreetItem: jobItem(1)}, JobUpdatedAt: 9}
			_, err := h.s.claims(ctx, &d, new(""))
			if err != nil || d.ClaimSource != tc.source || !slices.Equal(d.CandidateClaimCodes, tc.want) {
				t.Fatalf("候选 %v 来源 %s：%v", d.CandidateClaimCodes, d.ClaimSource, err)
			}
		})
	}
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `UPDATE resume_versions SET content='{"claim_ids":[]}' WHERE id=9`)
		if err != nil {
			return nil, err
		}
		for i := 6; i < 25; i++ {
			if _, err := tx.ExecContext(ctx, `INSERT INTO claims(code,experience_id,text,status,created_at,updated_at) VALUES(?,1,'检查查询结果','confirmed',1,1)`, fmt.Sprintf("E%02d", i)); err != nil {
				return nil, err
			}
		}
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	d := savedDraft{Draft: Draft{GreetItem: jobItem(1)}, JobUpdatedAt: 20}
	_, err := h.s.claims(ctx, &d, new(""))
	if err != nil || len(d.CandidateClaimCodes) != 15 || d.CandidateClaimCodes[0] != "E05" || d.CandidateClaimCodes[14] != "E17" {
		t.Fatalf("初始母版候选截取 %v，%v", d.CandidateClaimCodes, err)
	}
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `UPDATE claims SET text='核验30份引用文档' WHERE code='E24';
UPDATE claims SET text='整理40张海报' WHERE code='E23'`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	jd := "岗位职责：1. 优化检索；2. 核验引用；3. 设计海报。"
	if _, err := h.s.claims(ctx, &d, &jd); err != nil || d.CandidateClaimCodes[0] != "E24" || slices.Contains(d.CandidateClaimCodes, "E23") {
		t.Fatalf("截取前没有按前两条职责优先选量化要点：%v，%v", d.CandidateClaimCodes, err)
	}
}

func TestGreetingIdentity(t *testing.T) {
	edu := map[string]string{"edu[0].degree": "本科", "edu[0].end": "2025.06", "edu[0].major": "数学", "edu[1].degree": "硕士研究生", "edu[1].end": "预计2028年6月", "edu[1].major": "软件工程", "edu[1].school": "示例学校"}
	base := apply.GreetingIdentity{Degree: "硕士", Major: "软件工程", Cohort: "28届"}
	intern := base
	intern.DaysPerWeek, intern.InternMonths, intern.StartDate = 5, 6, "2027-03-01"
	campus := base
	campus.GraduationYear = 2028
	for _, tc := range []struct {
		kind, prefs string
		edu         map[string]string
		want        apply.GreetingIdentity
	}{
		{"intern", `{"days_per_week":5,"intern_months":6,"start_date":"2027-03-01","graduation_year":2027}`, edu, intern},
		{"intern", `{}`, edu, base},
		{"campus", `{"graduation_year":2028,"intern_months":6}`, edu, campus},
		{"social", `{}`, map[string]string{"edu[0].end": "在读"}, apply.GreetingIdentity{}},
	} {
		got, err := greetingIdentity(tc.edu, sqlitegen.Target{JobType: tc.kind, Prefs: tc.prefs})
		if err != nil || got != tc.want {
			t.Errorf("%s %s 得到 %+v，%v", tc.kind, tc.prefs, got, err)
		}
	}
}

func TestGreetingSecondCandidateAndCardEdit(t *testing.T) {
	ctx := t.Context()
	h := testHarness(t, apply.LevelQueue, apply.LevelDraft)
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO claims(code,experience_id,text,status,created_at,updated_at) VALUES('E06',1,'交付检索工具并核验30份文档','confirmed',1,1)`)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	first := greetingOutput{"参与平台维护，希望能进一步交流。", []string{"E05"}}
	second := greetingOutput{"您好，27届，交付了检索工具，核验30份文档。方便发您简历吗？", []string{"E06"}}
	bad := greetingOutput{"27届，交付检索工具，核验99份文档。", []string{"E06"}}
	calls := 0
	h.s.deps.Caller = callerFunc(func(context.Context, llmcall.Request) (llmcall.Result, error) {
		calls++
		raw, err := json.Marshal(greetingBatch{[]greetingOutput{first, second, bad}})
		return llmcall.Result{JSON: raw}, err
	})
	task := h.request(t, GreetItem{Recipient: recipient(1)})
	res := h.result(t, task)
	d := res.Drafts[0]
	if calls != 1 || d.Text != second.Text || d.Score == nil || d.Score.Total != 8 || len(d.Alternatives) != 1 || d.Alternatives[0].Text != first.Text {
		t.Fatalf("调用 %d 次，草稿 %+v", calls, d)
	}
	card, err := h.cards.Get(ctx, res.ProposalID)
	if err != nil {
		t.Fatal(err)
	}
	var payload CardItem
	if err := json.Unmarshal(card.Items[0].Payload, &payload); err != nil || len(payload.Alternatives) != 1 {
		t.Fatalf("卡片备选 %+v %v", payload, err)
	}
	payload.Text = payload.Alternatives[0].Text
	raw, _ := json.Marshal(payload)
	_, err = h.cards.Approve(ctx, card.ID, proposals.Approval{UpdatedAt: card.UpdatedAt, Edits: []proposals.ItemEdit{{Index: 0, Payload: raw}}})
	if err != nil {
		t.Fatal(err)
	}
	h.run(t)
	got := h.result(t, task).Drafts[0]
	if got.Status != "confirmed" || got.Text != first.Text || !slices.Equal(got.ClaimCodes, first.ClaimCodes) || got.Score.Cliche != -2 {
		t.Fatalf("换句后引用/得分 %+v", got)
	}
}

func TestGreetingAllThreeNeedEditing(t *testing.T) {
	h := testHarness(t, apply.LevelDraft, apply.LevelDraft)
	pool := greetingClaims{identity: apply.GreetingIdentity{Cohort: "28届"}, claims: []apply.SourceClaim{{Code: "E05", Text: "核验文档引用，处理30份文档"}}}
	first := []greetingOutput{{"您好。", []string{}}, {"28届，我核验文档引用，处理30份文档，接入Redis。", []string{"E05"}}, {"期待进一步沟通。", []string{}}}
	calls := 0
	h.s.deps.Caller = callerFunc(func(_ context.Context, r llmcall.Request) (llmcall.Result, error) {
		batch := first
		if calls > 0 {
			if calls != 1 || !strings.Contains(r.Call.Messages[0].Parts[2].Text, first[1].Text) {
				t.Fatal("没有只修订最佳候选")
			}
			batch = []greetingOutput{{"您好。", []string{}}}
		}
		calls++
		raw, err := json.Marshal(greetingBatch{batch})
		return llmcall.Result{JSON: raw}, err
	})
	d := savedDraft{CandidateClaimCodes: []string{"E05"}}
	rounds, err := h.s.generateCandidates(t.Context(), tasks.Task{}, &d, "核验文档", pool)
	if err != nil || calls != 2 || d.Status != "needs_edit" || d.Text != first[1].Text || len(d.Alternatives) > 0 || !rounds[0][1].Selected {
		t.Fatalf("草稿 %+v，轮次 %v，%v", d, rounds, err)
	}
}

func TestGreetingCompressesHighestBeforeUsingFallback(t *testing.T) {
	pool := greetingClaims{
		identity: apply.GreetingIdentity{Cohort: "28届"},
		claims: []apply.SourceClaim{
			{Code: "E05", Text: "核验文档引用后错误率从8%降到3%，工具已上线"},
			{Code: "E06", Text: "校对文档引用"},
		},
	}
	const closing = "方便发您简历吗？"
	pad := func(body string, length int) string {
		return body + strings.Repeat("好", length-utf8.RuneCountInString(body+closing)) + closing
	}
	long := pad("您好，28届，我核验文档引用后错误率降到3%，接入RAG。", 99)
	fallback := pad("您好，28届，我校对文档引用。", 76)
	short := "您好，28届，我核验文档引用后错误率降到3%。" + closing
	batch := []greetingOutput{{fallback, []string{"E06"}}, {long, []string{"E05"}}}
	for _, tc := range []struct {
		name, revision, want string
		validRevision        bool
	}{
		{"合格压缩稿胜出", short, short, true},
		{"仍超过压缩上限", pad(strings.TrimSuffix(short, closing), 76), fallback, false},
		{"丢失身份钩子", strings.Replace(short, "28届，", "", 1), fallback, false},
		{"丢失结尾请求", strings.TrimSuffix(short, closing), fallback, false},
		{"定性成果不能代替原数字", "您好，28届，我核验文档引用，工具已上线。" + closing, fallback, false},
		{"技术词仍无依据", strings.Replace(short, "。"+closing, "，接入RAG。"+closing, 1), fallback, false},
		{"压缩稿合格但得分更低", strings.Replace(short, "我核验", "非常感兴趣，非常契合，充满热情，我核验", 1), fallback, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := testHarness(t, apply.LevelDraft, apply.LevelDraft)
			calls := 0
			h.s.deps.Caller = callerFunc(func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
				calls++
				replies := batch
				if calls != 1 {
					var rev struct {
						Text     string          `json:"previous_text"`
						MaxChars int             `json:"max_chars"`
						Codes    []string        `json:"previous_claim_codes"`
						Findings []apply.Finding `json:"findings"`
					}
					parts := req.Call.Messages[0].Parts
					if calls != 2 || len(parts) != 3 || json.Unmarshal([]byte(parts[2].Text), &rev) != nil || rev.Text != long || rev.MaxChars != 75 || !slices.Equal(rev.Codes, []string{"E05"}) ||
						!slices.ContainsFunc(rev.Findings, func(f apply.Finding) bool { return f.Gate == apply.GateNewTech && !f.Hard }) {
						t.Fatal("压缩没有针对超长高分稿及其软提示")
					}
					replies = []greetingOutput{{tc.revision, []string{"E05"}}}
				}
				raw, err := json.Marshal(greetingBatch{replies})
				return llmcall.Result{JSON: raw}, err
			})
			d := savedDraft{CandidateClaimCodes: []string{"E05", "E06"}}
			rounds, err := h.s.generateCandidates(t.Context(), tasks.Task{}, &d, "核验文档引用", pool)
			if err != nil || calls != 2 || len(rounds) != 2 || d.Status != "draft" || d.Text != tc.want || len(d.Findings) > 0 {
				t.Fatalf("压缩后择优错误：%+v，调用 %d 次，%v", d, calls, err)
			}
			if rounds[0][1].Score.Total != 9 || rounds[0][0].Score.Total != 5 || rounds[1][0].Selected != (d.Text == short) ||
				(len(d.Alternatives) == 1) != tc.validRevision || len(d.Alternatives) > 1 {
				t.Fatalf("分数、选中标记或备选错误：%+v", rounds)
			}
		})
	}
}
