package profile

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func profileFixture(t *testing.T) (context.Context, *Service, *store.DB) {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	requireOK(t, err)
	t.Cleanup(func() { _ = db.Close() })
	sealer, err := secrets.NewSealer(bytes.Repeat([]byte{8}, 32))
	requireOK(t, err)
	now := func() time.Time { return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC) }
	return ctx, New(Deps{DB: db, Registry: db.Registry(sealer), Now: now}), db
}

func requireOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func fixtureSQL(t *testing.T, db *store.DB, query string, args ...any) {
	t.Helper()
	ctx := t.Context()
	requireOK(t, db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, query, args...)
		return nil, err
	}))
}

func seedClaims(t *testing.T, db *store.DB) {
	t.Helper()
	fixtureSQL(t, db, `INSERT INTO experiences (id, kind, title, period, created_at, updated_at)
		VALUES (1, 'project', '压测项目', '2025.07–2025.10', 0, 0),
		(2, 'project', '旧项目', '2024年9月', 3, 0), (3, 'work', '实习', '2023.06', 1, 0)`)
	fixtureSQL(t, db, `INSERT INTO claims (id, experience_id, code, title, text, involvement, has_metric, status, created_at, updated_at)
		VALUES (1, 1, 'E01', '压力测试', '🚀 压测达到 4k QPS', 'aware', 1, 'confirmed', 0, 0),
		(2, 1, 'E02', '草稿', '提升 30%', 'member', 1, 'pending', 0, 0),
		(3, 1, 'E03', '未采用', '测试标签', 'lead', 0, 'rejected', 0, 0)`)
	fixtureSQL(t, db, `INSERT INTO claim_sources (claim_id, kind, ref, excerpt, created_at)
		VALUES (1, 'mock', 'interview:1', '压测达到 4k QPS', 0)`)
}

func TestProfileLibraryFlow(t *testing.T) {
	ctx, s, db := profileFixture(t)
	current, err := s.CurrentTarget(ctx)
	requireOK(t, err)
	if current != 0 {
		t.Fatalf("空库当前方向 = %d", current)
	}
	first, err := s.CreateTarget(ctx, "后端开发", Campus)
	requireOK(t, err)
	second, err := s.CreateTarget(ctx, "平台开发", Intern)
	requireOK(t, err)
	current, err = s.CurrentTarget(ctx)
	requireOK(t, err)
	if current != first.ID {
		t.Fatalf("默认方向 = %d，期望 %d", current, first.ID)
	}
	requireOK(t, s.SetCurrentTarget(ctx, second.ID))
	current, err = s.CurrentTarget(ctx)
	requireOK(t, err)
	targets, err := s.Targets(ctx)
	requireOK(t, err)
	if current != second.ID || len(targets) != 2 || targets[0].Ordinal != 1 || targets[1].Ordinal != 2 ||
		first.MasterID == 0 || second.MasterID == 0 || first.MasterID == second.MasterID {
		t.Fatalf("方向、序号或母版错误：当前 %d，列表 %+v", current, targets)
	}
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		for _, target := range targets {
			var owner int64
			var kind, content string
			err := tx.QueryRowContext(ctx, "SELECT target_id, kind, content FROM resume_versions WHERE id = ?", target.MasterID).Scan(&owner, &kind, &content)
			if err != nil {
				return err
			}
			if owner != target.ID || kind != "master" || content != `{"claim_ids":[]}` {
				return fmt.Errorf("方向 %d 的母版归属或初始值错误", target.ID)
			}
		}
		return nil
	}))

	requireOK(t, s.PutRegistry(ctx, "profile.id_number", "证件号码示例"))
	if err := s.PutRegistry(ctx, "profile.start_date", "2027-03-01"); err == nil {
		t.Fatal("到岗时间写入登记库")
	}
	seedClaims(t, db)
	getClaim := func() Claim {
		t.Helper()
		rows, err := s.Experiences(ctx)
		requireOK(t, err)
		if len(rows) != 3 || rows[0].ID != 3 || rows[1].ID != 1 || rows[2].ID != 2 || len(rows[1].Claims) != 1 {
			t.Fatalf("经历排序或确认过滤错误：%+v", rows)
		}
		return rows[1].Claims[0]
	}
	claim := getClaim()
	if claim.Backed || !claim.HasMetric || len(claim.Metrics) != 1 || claim.Uses != 0 || len(claim.Sources) != 1 {
		t.Fatalf("模拟面试要点的数字或用途错误：%+v", claim)
	}

	file := filepath.Join(t.TempDir(), "压测报告.pdf")
	requireOK(t, os.WriteFile(file, []byte("%%附件样例"), 0600))
	evidence, err := s.ImportAttachment(ctx, file, "evidence", "")
	requireOK(t, err)
	requireOK(t, s.AddEvidence(ctx, claim.ID, evidence.ID))
	requireOK(t, s.AddEvidence(ctx, claim.ID, evidence.ID))
	claim = getClaim()
	if !claim.Backed || claim.Involvement != Aware || len(claim.Sources) != 2 ||
		claim.Sources[0].Name != "模拟面试" || claim.Sources[0].Excerpt != "压测达到 4k QPS" ||
		claim.Sources[1].Name != "压测报告.pdf" || claim.Sources[1].Kind != FromUpload {
		t.Fatalf("出处或参与程度错误：%+v", claim)
	}

	fixtureSQL(t, db, "UPDATE resume_versions SET content = ? WHERE id = ?", `{"claim_ids":[1,1]}`, first.MasterID)
	fixtureSQL(t, db, "UPDATE resume_versions SET content = ? WHERE id = ?", `{"claim_ids":[1]}`, second.MasterID)
	if claim := getClaim(); claim.Uses != 2 {
		t.Fatalf("应按版本去重计数：%+v", claim)
	}

	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		type agentClaim struct {
			Code        string      `json:"code"`
			Title       string      `json:"title"`
			Involvement Involvement `json:"involvement"`
			HasMetric   bool        `json:"has_metric"`
			Backed      bool        `json:"backed"`
		}
		rows, err := sqlitegen.New(tx).AgentClaims(ctx, 10)
		if err != nil {
			return err
		}
		if len(rows) != 1 {
			return fmt.Errorf("助手收到 %d 条要点", len(rows))
		}
		var got agentClaim
		if err := json.Unmarshal([]byte(rows[0]), &got); err != nil {
			return err
		}
		if got != (agentClaim{"E01", "压力测试", Aware, true, true}) {
			return fmt.Errorf("助手要点字段错误：%+v", got)
		}
		return nil
	}))

	edit := "完成压力测试"
	requireOK(t, s.UpdateClaim(ctx, claim.ID, ClaimEdit{Text: &edit}))
	claim = getClaim()
	if claim.HasMetric || claim.Backed || len(claim.Metrics) != 0 || len(claim.Sources) != 3 ||
		claim.Sources[2].Kind != FromManual || claim.Sources[2].Excerpt != edit {
		t.Fatalf("编辑正文后的出处或数字标记错误：%+v", claim)
	}
	requireOK(t, s.RemoveSource(ctx, claim.Sources[2].ID))
	if got := getClaim(); len(got.Sources) != 2 {
		t.Fatalf("移除出处失败：%+v", got.Sources)
	}
	org := "示例单位"
	period := "2026.07"
	requireOK(t, s.UpdateExperience(ctx, 1, ExperienceEdit{Org: &org, Period: &period}))
	rows, err := s.Experiences(ctx)
	requireOK(t, err)
	if rows[1].Org != org || rows[1].Period != period {
		t.Fatalf("经历编辑未写回：%+v", rows[1])
	}
	requireOK(t, s.DeleteClaim(ctx, claim.ID))
	requireOK(t, s.DeleteExperience(ctx, 1))
	rows, err = s.Experiences(ctx)
	requireOK(t, err)
	if len(rows) != 2 {
		t.Fatalf("还留有已删除的经历：%+v", rows)
	}
}

func TestTargetTypeSwitch(t *testing.T) {
	for _, tt := range []struct {
		from, to JobType
		oldKey   string
		oldValue any
	}{
		{Campus, Intern, "graduation_year", 2027},
		{Intern, Social, "intern_months", 4},
		{Social, Campus, "leave_status", "已离职"},
	} {
		t.Run(string(tt.from)+"_"+string(tt.to), func(t *testing.T) {
			ctx, s, _ := profileFixture(t)
			target, err := s.CreateTarget(ctx, "方向", tt.from)
			requireOK(t, err)
			requireOK(t, s.UpdateTarget(ctx, target.ID, TargetEdit{Prefs: map[string]any{
				tt.oldKey: tt.oldValue, "start_date": "2027-03-01",
			}}))
			requireOK(t, s.UpdateTarget(ctx, target.ID, TargetEdit{JobType: &tt.to}))
			targets, err := s.Targets(ctx)
			requireOK(t, err)
			got := targets[0]
			if got.JobType != tt.to || got.MasterID != target.MasterID || len(got.Prefs) != 1 || got.Prefs["start_date"] != "2027-03-01" {
				t.Fatalf("切换求职类型后的记录错误：%+v", got)
			}
			requireOK(t, s.ArchiveTarget(ctx, target.ID))
			current, err := s.CurrentTarget(ctx)
			requireOK(t, err)
			if current != 0 || !errors.Is(s.SetCurrentTarget(ctx, target.ID), sql.ErrNoRows) {
				t.Fatal("归档方向仍可切换")
			}
		})
	}
}

func TestTargetCardMerge(t *testing.T) {
	ctx, s, db := profileFixture(t)
	campus, err := s.CreateTarget(ctx, "校招方向", Campus)
	requireOK(t, err)
	intern, err := s.CreateTarget(ctx, "实习方向", Intern)
	requireOK(t, err)
	requireOK(t, s.SetCurrentTarget(ctx, intern.ID))
	for _, target := range []Target{campus, intern} {
		requireOK(t, s.UpdateTarget(ctx, target.ID, TargetEdit{Prefs: map[string]any{"cities": []string{"北京"}}}))
	}
	cards := proposals.New(proposals.Deps{DB: db, Now: s.now})
	requireOK(t, cards.Register(CardTarget, s.CardHandlers()[CardTarget]))

	for _, tt := range []struct {
		name, payload string
		target        int64
		versioned     bool
		wantStatus    string
		wantDate      string
	}{
		{"指定校招", fmt.Sprintf(`{"target_id":%d,"prefs":{"start_date":"2027-03-01"}}`, campus.ID), campus.ID, true, "done", "2027-03-01"},
		{"默认实习", `{"prefs":{"start_date":"2027-03-02","days_per_week":4}}`, intern.ID, false, "done", "2027-03-02"},
		{"非法实习字段", `{"prefs":{"start_date":"2027-03-03","salary":{"min":25,"max":30}}}`, intern.ID, false, "partial", "2027-03-02"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			item := proposals.DraftItem{Summary: "设置到岗时间", Payload: json.RawMessage(tt.payload)}
			if tt.versioned {
				targets, err := s.Targets(ctx)
				requireOK(t, err)
				item.Target, item.TargetUpdatedAt = fmt.Sprintf("targets/%d", tt.target), targets[0].UpdatedAt
			}
			id, err := cards.Create(ctx, proposals.Draft{Kind: CardTarget, Title: "修改求职目标", Source: proposals.FromConversation, SourceID: 1, Items: []proposals.DraftItem{item}})
			requireOK(t, err)
			card, err := cards.Get(ctx, id)
			requireOK(t, err)
			result, err := cards.Approve(ctx, id, proposals.Approval{UpdatedAt: card.UpdatedAt})
			requireOK(t, err)
			targets, err := s.Targets(ctx)
			requireOK(t, err)
			for _, got := range targets {
				if got.ID != tt.target {
					continue
				}
				cities, ok := got.Prefs["cities"].([]any)
				if result.Status != tt.wantStatus || got.Prefs["start_date"] != tt.wantDate || !ok || len(cities) != 1 || cities[0] != "北京" || got.Prefs["salary"] != nil {
					t.Fatalf("卡片合并错误：status=%s，方向=%+v", result.Status, got)
				}
			}
		})
	}
}

func TestRegistryMaskedViewAndReorder(t *testing.T) {
	ctx, s, db := profileFixture(t)
	values := []struct{ key, value, display string }{
		{"profile.name", "金丝雀甲", "•••"},
		{"profile.phone", "138 0000 0000", "138 **** 0000"},
		{"profile.email", "name@example.com", "****@example.com"},
		{"profile.id_number", "证件示例", "••••"},
		{"profile.city", "示例城市", "示例城市"},
		{"edu[0].school", "示例学校甲", "示例学校甲"},
		{"edu[1].major", "示例专业乙", "示例专业乙"},
		{"edu[2].school", "示例学校丙", "示例学校丙"},
	}
	for _, item := range values {
		requireOK(t, s.PutRegistry(ctx, item.key, item.value))
	}
	fields, err := s.RegistryFields(ctx)
	requireOK(t, err)
	encoded, err := json.Marshal(fields)
	requireOK(t, err)
	index := make(map[string]RegistryEntry)
	for _, entry := range fields {
		index[entry.Key] = entry
	}
	for _, tt := range values {
		t.Run(tt.key, func(t *testing.T) {
			entry := index[tt.key]
			if !entry.Set || entry.UpdatedAt == nil || entry.Display != tt.display {
				t.Fatalf("登记条目显示错误：%+v", entry)
			}
			if entry.Identity && entry.Display == tt.value {
				t.Fatal("身份字段列表显示了原值")
			}
			if entry.Identity && bytes.Contains(encoded, []byte(tt.value)) {
				t.Fatal("序列化登记列表时泄露身份值")
			}
			revealed, err := s.RevealRegistry(ctx, tt.key)
			requireOK(t, err)
			if revealed != tt.value {
				t.Fatal("本机显示未能还原原值")
			}
		})
	}
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).ListRegistryFields(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			if row.Encrypted != 1 {
				return errors.New("登记值必须加密存储")
			}
		}
		return nil
	}))
	requireOK(t, s.RemoveEducation(ctx, 0))
	for _, tt := range []struct{ key, want string }{
		{"edu[0].school", ""}, {"edu[0].major", "示例专业乙"}, {"edu[1].school", "示例学校丙"}, {"edu[2].school", ""},
	} {
		got, err := s.RevealRegistry(ctx, tt.key)
		requireOK(t, err)
		if got != tt.want {
			t.Fatalf("教育顺序错误：%s", tt.key)
		}
	}
	requireOK(t, s.DeleteRegistry(ctx, "profile.id_number"))
	got, err := s.RevealRegistry(ctx, "profile.id_number")
	requireOK(t, err)
	if got != "" {
		t.Fatal("登记字段删除后仍可显示")
	}
}

func TestOnboardingState(t *testing.T) {
	ctx, s, db := profileFixture(t)
	check := func(want OnboardingState) {
		t.Helper()
		got, err := s.Onboarding(ctx)
		requireOK(t, err)
		if got != want {
			t.Fatalf("首次打开状态 %+v，期望 %+v", got, want)
		}
	}
	check(OnboardingState{})
	requireOK(t, db.PutSetting(ctx, "models.routing", json.RawMessage(`{"fallback":{"provider":"local","model":"spare"}}`)))
	check(OnboardingState{})
	requireOK(t, db.PutSetting(ctx, "models.routing", json.RawMessage(`{"main":{"provider":"local","model":"main"}}`)))
	check(OnboardingState{Model: true})
	// 旧版只配了三档的也算配好
	requireOK(t, db.PutSetting(ctx, "models.routing", json.RawMessage(`{"tiers":{"strong":{"provider":"local","model":"strong"}}}`)))
	check(OnboardingState{Model: true})
	seedClaims(t, db)
	target, err := s.CreateTarget(ctx, "方向", Campus)
	requireOK(t, err)
	check(OnboardingState{Model: true, Experience: true, Target: true})
	requireOK(t, s.DismissOnboarding(ctx))
	requireOK(t, s.SetCurrentTarget(ctx, target.ID))
	requireOK(t, s.ArchiveTarget(ctx, target.ID))
	check(OnboardingState{Model: true, Experience: true, Dismissed: true})
}

func TestAttachmentFilename(t *testing.T) {
	for _, tt := range []struct{ name, extension, want string }{
		{"压测报告.pdf", "", "压测报告.pdf"},
		{"新/名\\称\x01", ".pdf", "新名称.pdf"},
		{"新标题.PDF", ".pdf", "新标题.pdf"},
		{"..", ".pdf", "附件.pdf"},
		{strings.Repeat("测", 100) + ".pdf", "", strings.Repeat("测", 78) + ".pdf"},
	} {
		if got := attachmentFilename(tt.name, tt.extension); got != tt.want {
			t.Fatalf("文件名 %q，期望 %q", got, tt.want)
		}
	}
}
