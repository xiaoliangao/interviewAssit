package outward

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/tasks"
)

func TestPlatformIssueCards(t *testing.T) {
	for _, tt := range []struct {
		kind     string
		label    string
		wantCard string
		state    string
	}{
		{"captcha", "图形验证码", CardBlocked, "queued"},
		{"slider", "滑块验证", CardBlocked, "queued"},
		{"sms", "短信验证", CardBlocked, "queued"},
		{"quota", "平台次数提示", CardBlocked, "queued"},
		{"structure", "页面结构不符", CardStructure, "waiting_user"},
	} {
		t.Run(tt.kind, func(t *testing.T) {
			ctx := t.Context()
			db := openDB(t, t.TempDir())
			defer db.Close()
			now := time.Unix(10000, 0)
			clock := func() time.Time { return now }
			q, cards, _ := setup(t, db, clock, Deps{})
			issue := error(&browser.BlockedError{Platform: "boss", Kind: tt.kind, Detail: tt.label})
			const outline = "main > list[0]"
			if tt.kind == "structure" {
				issue = &browser.StructureError{Platform: "boss", Expected: "岗位列表", Outline: outline}
			}
			calls := 0
			handler := func(ctx context.Context, task tasks.Task) error {
				calls++
				if calls == 1 {
					tasks.SetProgress(ctx, "第 6 页")
					return issue
				}
				return nil
			}
			q.RegisterWith("jobs.collect", handler, tasks.TaskOptions{Network: true})
			first, err := q.Enqueue(ctx, tasks.Spec{Kind: "jobs.collect", Platform: "boss"})
			if err != nil {
				t.Fatal(err)
			}
			second, err := q.Enqueue(ctx, tasks.Spec{Kind: "jobs.collect", Platform: "boss"})
			if err != nil {
				t.Fatal(err)
			}
			other, err := q.Enqueue(ctx, tasks.Spec{Kind: "jobs.collect", Platform: "other"})
			if err != nil {
				t.Fatal(err)
			}
			if ran, err := q.RunOne(ctx); !ran || err != nil {
				t.Fatalf("处理页面异常 = %v, %v", ran, err)
			}
			card := onlyCard(t, cards, tt.wantCard)
			if len(card.Items) != 1 {
				t.Fatalf("暂停卡片选项 = %+v", card.Items)
			}
			var payload platformChoice
			if err := json.Unmarshal(card.Items[0].Payload, &payload); err != nil {
				t.Fatal(err)
			}
			if payload.Platform != "boss" || payload.Kind != tt.kind || payload.PauseID == "" || len(payload.Tasks) != 2 ||
				payload.Tasks[0].ID != first.ID || payload.Tasks[1].ID != second.ID ||
				payload.Tasks[0].KindLabel != "采集岗位" || payload.Tasks[0].Progress != "第 6 页" {
				t.Fatalf("暂停卡片载荷 = %+v", payload)
			}
			if tt.kind == "structure" {
				if payload.Outline != outline || payload.Expected != "岗位列表" || card.Title != "BOSS 直聘页面结构不符" ||
					card.Items[0].Summary != "已处理，恢复" {
					t.Fatalf("结构卡片 = %+v，载荷 = %+v", card, payload)
				}
			} else if card.Title != "BOSS 直聘出现"+tt.label || card.Items[0].Summary != "已完成验证" {
				t.Fatalf("平台验证卡片 = %+v", card)
			}

			// 新队列以磁盘状态继续拦截，同一暂停不会再次创建卡片。
			q, cards, _ = setup(t, db, clock, Deps{})
			q.Register("jobs.collect", handler)
			status, err := q.Status(ctx)
			pause := status.PausedPlatforms["boss"]
			if err != nil || pause.Kind != tt.kind || pause.Reason != tt.label ||
				pause.StartedAt != now.UnixMilli() || len(pause.Tasks) != 2 {
				t.Fatalf("暂停状态 = %+v, %v", status, err)
			}
			if err := q.Wait(ctx, "boss"); !errors.Is(err, browser.ErrPaused) {
				t.Fatalf("平台闸门 = %v", err)
			}
			if ran, err := q.RunOne(ctx); !ran || err != nil {
				t.Fatalf("其他平台未运行：%v, %v", ran, err)
			}
			if row, err := db.TaskByID(ctx, other.ID); err != nil || row.State != "done" {
				t.Fatalf("其他平台任务 = %+v, %v", row, err)
			}
			if ran, err := q.RunOne(ctx); ran || err != nil {
				t.Fatalf("已暂停平台获租约：%v, %v", ran, err)
			}
			if row, err := db.TaskByID(ctx, first.ID); err != nil || row.State != tt.state || row.Attempts != 0 {
				t.Fatalf("暂停中的任务 = %+v, %v", row, err)
			}
			if next := onlyCard(t, cards, tt.wantCard); next.ID != card.ID || next.UpdatedAt != card.UpdatedAt {
				t.Fatalf("重复生成或修改了暂停卡片：%+v", next)
			}

			approveChoice(t, cards, card, 0)
			status, err = q.Status(ctx)
			if err != nil || len(status.PausedPlatforms) != 0 {
				t.Fatalf("处理卡片后仍暂停：%+v, %v", status, err)
			}
			if ran, err := q.RunOne(ctx); !ran || err != nil {
				t.Fatalf("恢复后任务未执行：%v, %v", ran, err)
			}
			if row, err := db.TaskByID(ctx, first.ID); err != nil || row.State != "done" || row.Attempts != 1 {
				t.Fatalf("恢复后的任务 = %+v, %v", row, err)
			}
		})
	}
}

type flakyCreator struct {
	inner proposals.Creator
	fail  bool
}

func TestBlockedOutwardActionStillRequiresReview(t *testing.T) {
	ctx := t.Context()
	db := openDB(t, t.TempDir())
	defer db.Close()
	q, cards, s := setup(t, db, time.Now, Deps{})
	a := reserve(t, s, Intent{Kind: Apply, TargetRef: "jobs/9"})
	q.RegisterWith("submit", func(ctx context.Context, task tasks.Task) error {
		_, err := s.Run(ctx, a.ID, task, func(context.Context, Action) error {
			return &browser.BlockedError{Platform: "boss", Kind: "slider"}
		}, func(context.Context, Action) (json.RawMessage, bool, error) {
			t.Error("动作返回验证提示后仍核对回执")
			return nil, false, nil
		})
		return err
	}, tasks.TaskOptions{Network: true})
	task, err := q.Enqueue(ctx, tasks.Spec{Kind: "submit", Platform: "boss"})
	if err != nil {
		t.Fatal(err)
	}
	if ran, err := q.RunOne(ctx); !ran || err != nil {
		t.Fatalf("检测到验证时的动作 = %v, %v", ran, err)
	}
	pending, err := cards.ListPending(ctx)
	if err != nil || len(pending) != 2 || pending[0].Kind == pending[1].Kind {
		t.Fatalf("缺少结果核实或平台验证卡片：%+v, %v", pending, err)
	}
	if err := q.Wait(ctx, "boss"); !errors.Is(err, browser.ErrPaused) {
		t.Fatalf("平台闸门 = %v", err)
	}
	if row, err := db.TaskByID(ctx, task.ID); err != nil || row.State != "waiting_user" {
		t.Fatalf("任务 = %+v, %v", row, err)
	}
}

func (c *flakyCreator) Create(ctx context.Context, d proposals.Draft) (int64, error) {
	if c.fail {
		return 0, errors.New("模拟确认卡片提交失败")
	}
	return c.inner.Create(ctx, d)
}

func TestMissingUnknownCardRecovered(t *testing.T) {
	ctx := t.Context()
	db := openDB(t, t.TempDir())
	defer db.Close()
	creator := &flakyCreator{inner: proposals.New(proposals.Deps{DB: db}), fail: true}
	q, cards, s := setup(t, db, time.Now, Deps{Proposals: creator})
	a := reserve(t, s, Intent{Kind: Greet, TargetRef: "jobs/9"})
	q.Register("test", func(ctx context.Context, task tasks.Task) error {
		_, err := s.Run(ctx, a.ID, task, func(context.Context, Action) error { return nil },
			func(context.Context, Action) (json.RawMessage, bool, error) { return nil, false, nil })
		return err
	})
	if _, err := q.Enqueue(ctx, tasks.Spec{Kind: "test"}); err != nil {
		t.Fatal(err)
	}
	if ran, err := q.RunOne(ctx); !ran || err != nil {
		t.Fatalf("不明动作 = %v, %v", ran, err)
	}
	if pending, err := cards.ListPending(ctx); err != nil || len(pending) != 0 {
		t.Fatalf("模拟失败前卡片已写入：%+v, %v", pending, err)
	}
	creator.fail = false
	if err := q.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	onlyCard(t, cards, CardUnknown)
}
