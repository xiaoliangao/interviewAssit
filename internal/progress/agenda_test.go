package progress

import (
	"testing"
	"time"

	"cv/internal/apply"
	"cv/internal/followup"
)

func TestAgendaSourcesAndReminder(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	draft := f.app(t, "示例公司", "后端", apply.StatusDraft)
	deadline := f.now.AddDate(0, 0, 1).UnixMilli()
	f.exec(t, "UPDATE jobs SET deadline = ? WHERE id = ?", deadline, draft.JobID)
	anchor := f.now.UnixMilli()
	week, err := f.s.Week(ctx, anchor)
	must(t, err)
	if len(week.Items) != 1 || week.Items[0].Source.Kind != "job" || week.Items[0].Source.JobID != draft.JobID ||
		week.Items[0].RemindBeforeS != 86400 {
		t.Fatalf("缺少草稿岗位的网申截止 %+v", week)
	}
	weekStart := time.UnixMilli(week.Start).In(f.now.Location())
	if weekStart.Weekday() != time.Monday || weekStart.Hour() != 0 {
		t.Fatalf("周起始时间 %v", weekStart)
	}
	start := f.now.Add(20 * time.Minute).UnixMilli()
	manual, err := f.s.AddAgenda(ctx, ManualAgenda{Title: "准备材料", StartsAt: start, RemindBeforeS: 10 * 60})
	must(t, err)
	must(t, f.s.RunReminders(ctx))
	if len(f.notifications) != 1 || f.notifications[0].AgendaID != week.Items[0].ID {
		t.Fatalf("提前发了手动项或漏掉截止 %+v", f.notifications)
	}
	f.now = f.now.Add(10 * time.Minute)
	must(t, f.s.RunReminders(ctx))
	must(t, f.s.RunReminders(ctx))
	if len(f.notifications) != 2 || f.notifications[1].Kind != "reminder" || f.notifications[1].AgendaID != manual {
		t.Fatalf("提醒不准时或重复 %+v", f.notifications)
	}
	item, err := f.s.GetAgenda(ctx, manual)
	must(t, err)
	if item.Source.Kind != "manual" || item.RemindedAt == nil {
		t.Fatalf("日程 %+v", item)
	}
	must(t, f.s.MoveAgenda(ctx, manual, start+30_000, nil))
	must(t, f.s.SetAgendaDone(ctx, manual, true))
	month, err := f.s.Month(ctx, anchor)
	must(t, err)
	if len(month.Items) != 1 || month.Items[0].DoneAt == nil || month.Items[0].StartsAt != start+30_000 {
		t.Fatalf("月视图、时间修改或标记完成失败 %+v", month)
	}
	must(t, f.s.DeleteAgenda(ctx, manual))
	month, err = f.s.Month(ctx, anchor)
	must(t, err)
	if len(month.Items) != 0 {
		t.Fatalf("删除的日程仍在 %+v", month)
	}

	input := followup.AgendaInput{Kind: followup.AgendaOfferReply, Title: "答复截止", StartsAt: deadline,
		ApplicationID: &draft.ID, Source: &followup.AgendaSource{Kind: "email", MessageID: 88}}
	first, err := f.s.Put(ctx, input)
	must(t, err)
	input.StartsAt += 10_000
	second, err := f.s.Put(ctx, input)
	must(t, err)
	if first != second {
		t.Fatal("同一来源更新时重复建日程")
	}
	item, err = f.s.GetAgenda(ctx, second)
	must(t, err)
	if item.StartsAt != input.StartsAt || item.Source.MessageID != 88 {
		t.Fatalf("新时间或来源错误 %+v", item)
	}
}

func TestShieldClockAndOptOut(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	var events []followup.ShieldState
	unsubscribe := f.s.OnChange(func(state followup.ShieldState) { events = append(events, state) })
	defer unsubscribe()
	first := f.now.Add(time.Hour)
	middle := first.Add(time.Hour)
	end := middle.Add(time.Hour)
	assessmentSlot := func(title string, start, end time.Time) int64 {
		until := end.UnixMilli()
		id, err := f.s.Put(ctx, followup.AgendaInput{
			Kind: followup.AgendaAssessment, Title: title, StartsAt: start.UnixMilli(), EndsAt: &until,
		})
		must(t, err)
		return id
	}
	firstID := assessmentSlot("笔试", first, middle)
	secondID := assessmentSlot("测评", middle, end)
	must(t, f.s.SetAgendaShield(ctx, firstID, false))
	view, err := f.s.GetAgenda(ctx, firstID)
	must(t, err)
	if !view.ShieldAllowed || view.ShieldEnabled {
		t.Fatalf("关闭护盾后仍显示开启 %+v", view)
	}
	state := func(on, manual bool, until int64) {
		t.Helper()
		got, err := f.s.State(ctx)
		must(t, err)
		if got.On != on || got.Manual != manual || got.Until != until {
			t.Fatalf("时钟 %v，护盾 %+v", f.now, got)
		}
	}
	f.now = first.Add(-time.Millisecond)
	state(false, false, 0)
	f.now = first
	state(false, false, 0)
	must(t, f.s.SetAgendaShield(ctx, firstID, true))
	state(true, false, middle.UnixMilli())
	f.now = middle
	state(true, false, end.UnixMilli())
	if len(events) != 3 || !events[0].On || events[1].On || !events[2].On || events[2].Title != "测评" {
		t.Fatalf("相邻时段的开关顺序 %+v", events)
	}
	must(t, f.s.Extend(ctx, 30*time.Minute))
	f.now = end
	state(true, false, end.Add(30*time.Minute).UnixMilli())

	reopened := New(Deps{DB: f.db, Now: func() time.Time { return f.now }})
	saved, err := reopened.State(ctx)
	must(t, err)
	if !saved.On || saved.Until != end.Add(30*time.Minute).UnixMilli() {
		t.Fatalf("重启丢失延长状态 %+v", saved)
	}
	must(t, f.s.End(ctx))
	state(false, false, 0)
	must(t, f.s.Start(ctx, end.Add(90*time.Minute)))
	state(true, true, end.Add(90*time.Minute).UnixMilli())
	f.now = end.Add(90 * time.Minute)
	state(false, false, 0)

	thirdEnd := f.now.Add(time.Hour)
	_ = assessmentSlot("手动结束", f.now, thirdEnd)
	state(true, false, thirdEnd.UnixMilli())
	must(t, f.s.End(ctx))
	state(false, false, 0)
	must(t, f.s.SetAgendaShield(ctx, secondID, false))
	state(false, false, 0)
}

func TestRealShieldCloseCarriesInterview(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	app := f.app(t, "示例公司", "后端", apply.StatusApplied)
	start := f.now.Add(time.Minute)
	f.model.output = Signal{Kind: interview, StartsAt: start.UnixMilli(), Quote: "邀请面试"}
	id := f.message(t, "email", "in", "真实面试", "邀请面试", "[]", "", app.ID)
	must(t, f.s.Ingest(ctx, id))
	f.runTask(t)
	cardID, _ := f.signalCard(t, id)
	_, err := f.approval(t, cardID, nil)
	must(t, err)
	var events []followup.ShieldState
	cancel := f.s.OnChange(func(state followup.ShieldState) { events = append(events, state) })
	defer cancel()
	f.now = start
	must(t, f.s.TickShield(ctx))
	f.now = start.Add(time.Hour)
	must(t, f.s.TickShield(ctx))
	if len(events) != 2 || !events[0].On || events[1].On || !events[1].Real || events[1].InterviewID == nil {
		t.Fatalf("关闭真实面试时缺少速记依据 %+v", events)
	}
}
