package profile

import (
	"database/sql"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"

	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func TestCreateTargetCard(t *testing.T) {
	ctx, s, db := profileFixture(t)
	cards := proposals.New(proposals.Deps{DB: db, Now: s.now})
	requireOK(t, cards.Register(CardCreateTarget, s.CardHandlers()[CardCreateTarget]))
	var current int64
	var changes []store.Change
	t.Cleanup(db.Subscribe(func(change store.Change) { changes = append(changes, change) }))
	for i, tt := range []struct {
		name, payload, prefs string
		jobType              JobType
	}{
		{"上海后端实习", `{"name":" 上海后端实习 ","job_type":"intern","prefs":{"cities":["上海"],"days_per_week":4,"start_date":"2027-03-01"}}`,
			`{"cities":["上海"],"days_per_week":4,"start_date":"2027-03-01"}`, Intern},
		{"后端校招", `{"name":"后端校招","job_type":"campus"}`, `{}`, Campus},
	} {
		id, err := cards.Create(ctx, proposals.Draft{
			Kind: CardCreateTarget, Title: "新建求职方向", Source: proposals.FromConversation, SourceID: 1,
			Items: []proposals.DraftItem{{Summary: tt.name, Payload: json.RawMessage(tt.payload)}},
		})
		requireOK(t, err)
		before, err := s.Targets(ctx)
		requireOK(t, err)
		if len(before) != i {
			t.Fatalf("确认前方向数 = %d，期望 %d", len(before), i)
		}
		card, err := cards.Get(ctx, id)
		requireOK(t, err)
		changes = nil
		approved, err := cards.Approve(ctx, id, proposals.Approval{UpdatedAt: card.UpdatedAt})
		requireOK(t, err)
		if result := approved.Items[0].Result; approved.Status != "done" || result == nil || result.Message != "已新建求职方向「"+tt.name+"」" {
			t.Fatalf("确认结果错误：%s，%+v", approved.Status, result)
		}
		targets, err := s.Targets(ctx)
		requireOK(t, err)
		if len(targets) != i+1 {
			t.Fatalf("确认后方向数 = %d，期望 %d", len(targets), i+1)
		}
		target := targets[i]
		prefs, err := json.Marshal(target.Prefs)
		requireOK(t, err)
		if target.Name != tt.name || target.JobType != tt.jobType || string(prefs) != tt.prefs || target.MasterID == 0 {
			t.Fatalf("方向内容错误：%+v", target)
		}
		if i == 0 {
			current = target.ID
		}
		if !slices.Contains(changes, store.Change{Table: "targets", ID: target.ID}) ||
			!slices.Contains(changes, store.Change{Table: "resume_versions", ID: target.MasterID}) ||
			slices.Contains(changes, store.Change{Table: "settings"}) != (i == 0) {
			t.Fatalf("卡片的变更事件错误：%+v", changes)
		}
		selected, err := s.CurrentTarget(ctx)
		requireOK(t, err)
		if selected != current {
			t.Fatalf("当前方向 = %d，期望 %d", selected, current)
		}
		var saved, title, kind string
		var owner int64
		requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			saved, err = sqlitegen.New(tx).GetSetting(ctx, currentTargetKey)
			if err != nil {
				return err
			}
			return tx.QueryRowContext(ctx, "SELECT target_id, title, kind FROM resume_versions WHERE id = ?", target.MasterID).Scan(&owner, &title, &kind)
		}))
		if saved != strconv.FormatInt(current, 10) || owner != target.ID || title != tt.name+" · 母版" || kind != "master" {
			t.Fatalf("当前方向设置或母版错误：%s，%d %q %q", saved, owner, title, kind)
		}
	}
}

func TestCheckCreateTargetCard(t *testing.T) {
	ctx, s, db := profileFixture(t)
	_, err := s.CreateTarget(ctx, "现有方向", Campus)
	requireOK(t, err)
	archived, err := s.CreateTarget(ctx, "归档方向", Intern)
	requireOK(t, err)
	requireOK(t, s.ArchiveTarget(ctx, archived.ID))
	check := s.CardHandlers()[CardCreateTarget].Check
	for _, tt := range []struct{ name, payload, wantError string }{
		{"缺少名称", `{"job_type":"intern"}`, "请输入方向名称"},
		{"类型无效", `{"name":"方向","job_type":"unknown"}`, "请选择求职类型"},
		{"不支持的字段", `{"name":"方向","job_type":"intern","prefs":{"salary":{"min":20,"max":30}}}`, "不支持字段 salary；这种求职类型可用的字段：cities、"},
		{"字段格式错误", `{"name":"方向","job_type":"intern","prefs":{"cities":"上海"}}`, `「城市」（cities）的格式无效，应为文字数组`},
		{"偏好不是对象", `{"name":"方向","job_type":"intern","prefs":null}`, "须为有效的 JSON 对象"},
		{"未知卡片字段", `{"name":"方向","job_type":"intern","target_id":1}`, "卡片的内容无效"},
		{"活跃方向同名", `{"name":" 现有方向 ","job_type":"intern"}`, "已有同名求职方向，请改用改求职目标卡片"},
		{"归档方向同名", `{"name":"归档方向","job_type":"intern"}`, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := db.ReadTx(ctx, func(tx *sql.Tx) error {
				return check(ctx, tx, proposals.Item{Payload: json.RawMessage(tt.payload)})
			})
			if tt.wantError == "" {
				requireOK(t, err)
			} else if err == nil || !strings.Contains(err.Error(), tt.wantError) {
				t.Fatalf("校验错误 = %v，期望 %q", err, tt.wantError)
			}
		})
	}
}

func TestCreateTargetCardRechecksDuplicateAtApproval(t *testing.T) {
	ctx, s, db := profileFixture(t)
	cards := proposals.New(proposals.Deps{DB: db, Now: s.now})
	requireOK(t, cards.Register(CardCreateTarget, s.CardHandlers()[CardCreateTarget]))
	id, err := cards.Create(ctx, proposals.Draft{
		Kind: CardCreateTarget, Title: "新建求职方向", Source: proposals.FromConversation, SourceID: 1,
		Items: []proposals.DraftItem{{Summary: "后端实习", Payload: json.RawMessage(`{"name":"后端实习","job_type":"intern"}`)}},
	})
	requireOK(t, err)
	created, err := s.CreateTarget(ctx, "后端实习", Intern)
	requireOK(t, err)
	card, err := cards.Get(ctx, id)
	requireOK(t, err)
	approved, err := cards.Approve(ctx, id, proposals.Approval{UpdatedAt: card.UpdatedAt})
	requireOK(t, err)
	targets, err := s.Targets(ctx)
	requireOK(t, err)
	if approved.Status != "partial" || len(targets) != 1 || targets[0].ID != created.ID {
		t.Fatalf("未拦截提卡后的同名记录：卡片 %s，方向 %+v", approved.Status, targets)
	}
}
