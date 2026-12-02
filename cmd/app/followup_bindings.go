package main

// 日程、护盾、进度卡片和 Offer 绑定的时间一律用 Unix 毫秒。

import (
	"context"
	"encoding/base64"
	"errors"
	"sync"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/apply"
	"cv/internal/dashboard"
	"cv/internal/followup"
	"cv/internal/offers"
	"cv/internal/profile"
	"cv/internal/progress"
)

var errNotReady = errors.New("服务尚未就绪")

// ---- 日程（P） ----

type AgendaBinding struct{ c *core }

func (b AgendaBinding) p() (*progress.Service, error) {
	if b.c.Progress == nil {
		return nil, errNotReady
	}
	return b.c.Progress, nil
}

func (b AgendaBinding) Week(ctx context.Context, anchorMs int64) (progress.AgendaRange, error) {
	p, err := b.p()
	if err != nil {
		return progress.AgendaRange{}, err
	}
	return p.Week(ctx, anchorMs)
}

func (b AgendaBinding) Month(ctx context.Context, anchorMs int64) (progress.AgendaRange, error) {
	p, err := b.p()
	if err != nil {
		return progress.AgendaRange{}, err
	}
	return p.Month(ctx, anchorMs)
}

func (b AgendaBinding) Get(ctx context.Context, id int64) (progress.AgendaItem, error) {
	p, err := b.p()
	if err != nil {
		return progress.AgendaItem{}, err
	}
	return p.GetAgenda(ctx, id)
}

func (b AgendaBinding) Add(ctx context.Context, item progress.ManualAgenda) (int64, error) {
	p, err := b.p()
	if err != nil {
		return 0, err
	}
	return p.AddAgenda(ctx, item)
}

func (b AgendaBinding) Move(ctx context.Context, id, startsAt int64, endsAt *int64) error {
	p, err := b.p()
	if err != nil {
		return err
	}
	return p.MoveAgenda(ctx, id, startsAt, endsAt)
}

func (b AgendaBinding) Delete(ctx context.Context, id int64) error {
	p, err := b.p()
	if err != nil {
		return err
	}
	return p.DeleteAgenda(ctx, id)
}

func (b AgendaBinding) SetDone(ctx context.Context, id int64, done bool) error {
	p, err := b.p()
	if err != nil {
		return err
	}
	return p.SetAgendaDone(ctx, id, done)
}

func (b AgendaBinding) SetShield(ctx context.Context, id int64, enabled bool) error {
	p, err := b.p()
	if err != nil {
		return err
	}
	return p.SetAgendaShield(ctx, id, enabled)
}

// Message 打开日程或进度卡片的来源原文（只在本机显示）。
func (b AgendaBinding) Message(ctx context.Context, id int64) (progress.MessageSource, error) {
	p, err := b.p()
	if err != nil {
		return progress.MessageSource{}, err
	}
	return p.GetMessage(ctx, id)
}

// PreviewSignal 是进度卡片「修改」时的预览：选了哪份投递、改了时间后的新状态和冲突。
func (b AgendaBinding) PreviewSignal(ctx context.Context, proposalID, applicationID int64, edits *progress.SignalEdits) (progress.SignalCard, error) {
	p, err := b.p()
	if err != nil {
		return progress.SignalCard{}, err
	}
	return p.PreviewSignal(ctx, proposalID, applicationID, edits)
}

// AddForCard 是进度卡片里「补录这份投递」：没有对得上的投递时先建一份。
func (b AgendaBinding) AddForCard(ctx context.Context, proposalID int64, in progress.BackfillInput) (apply.Application, error) {
	p, err := b.p()
	if err != nil {
		return apply.Application{}, err
	}
	return p.AddForCard(ctx, proposalID, in)
}

// Recognize 在本机识别截图里的文字（PRG-16）：图片不发给任何服务，识别结果按外部内容处理。
func (b AgendaBinding) Recognize(_ context.Context, imageBase64 string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(imageBase64)
	if err != nil {
		return "", errors.New("图片数据无效")
	}
	return b.c.shell.ocr.recognizeText(raw)
}

// FromText 是截图识别：界面在本机识别出文字后交给这里出一张待处理卡片（PRG-16）。
func (b AgendaBinding) FromText(ctx context.Context, text string, conversationID int64) (int64, error) {
	p, err := b.p()
	if err != nil {
		return 0, err
	}
	return p.FromText(ctx, text, conversationID)
}

// ---- 面试护盾（P 管状态，宿主管窗口、托盘、通知和后台暂停） ----

var shieldChanged = mygo.NewEvent[followup.ShieldState]("shield:changed")

type ShieldBinding struct{ c *core }

func (b ShieldBinding) State(ctx context.Context) (followup.ShieldState, error) {
	if b.c.Progress == nil {
		return followup.ShieldState{}, nil
	}
	return b.c.Progress.State(ctx)
}

// Start 手动打开，到 untilMs 自动关。
func (b ShieldBinding) Start(ctx context.Context, untilMs int64) error {
	if b.c.Progress == nil {
		return errNotReady
	}
	return b.c.Progress.Start(ctx, time.UnixMilli(untilMs))
}

func (b ShieldBinding) Extend(ctx context.Context, minutes int) error {
	if b.c.Progress == nil {
		return errNotReady
	}
	return b.c.Progress.Extend(ctx, time.Duration(minutes)*time.Minute)
}

func (b ShieldBinding) End(ctx context.Context) error {
	if b.c.Progress == nil {
		return errNotReady
	}
	return b.c.Progress.End(ctx)
}

// watchShield 把护盾的开关接到宿主：通知静音（notifier 自己查）、后台暂停、托盘去掉消息内容、界面换护盾页。
func watchShield(c *core) (off func()) {
	if c.Progress == nil {
		return func() {}
	}
	// 护盾关闭时只恢复它自己暂停的队列。
	var mu sync.Mutex
	var pausedByShield bool
	apply := func(st followup.ShieldState) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		mu.Lock()
		if st.On && !pausedByShield {
			if status, err := c.Queue.Status(ctx); err == nil && !status.PausedAll {
				if err := c.Queue.SetPausedAll(ctx, true); err == nil {
					pausedByShield = true
				}
			}
		} else if !st.On && pausedByShield {
			if err := c.Queue.SetPausedAll(ctx, false); err == nil {
				pausedByShield = false
			}
		}
		mu.Unlock()
		_ = shieldChanged.Broadcast(st)
		c.scheduleTrayRefresh()
	}

	if st, err := c.Progress.State(context.Background()); err == nil && st.On {
		apply(st)
	}
	return c.Progress.OnChange(apply)
}

// ---- Offer 与进度页（O） ----

type OffersBinding struct{ c *core }

func (b OffersBinding) Compare(ctx context.Context, jobType profile.JobType, targetID int64) (offers.Comparison, error) {
	if b.c.OfferService == nil {
		return offers.Comparison{}, errNotReady
	}
	return b.c.OfferService.Compare(ctx, jobType, targetID)
}

func (b OffersBinding) EditField(ctx context.Context, offerID int64, key, text string) (offers.Offer, error) {
	if b.c.OfferService == nil {
		return offers.Offer{}, errNotReady
	}
	return b.c.OfferService.EditField(ctx, offerID, key, text)
}

func (b OffersBinding) PrepareCloseout(ctx context.Context, offerID int64) (int64, error) {
	if b.c.OfferService == nil {
		return 0, errNotReady
	}
	return b.c.OfferService.PrepareCloseout(ctx, offerID)
}

func (b OffersBinding) CloseoutCard(ctx context.Context, planID int64) (int64, error) {
	if b.c.OfferService == nil {
		return 0, errNotReady
	}
	return b.c.OfferService.CloseoutCard(ctx, planID)
}

func (b OffersBinding) CloseoutResult(ctx context.Context, planID int64) (offers.CloseoutResult, error) {
	if b.c.OfferService == nil {
		return offers.CloseoutResult{}, errNotReady
	}
	return b.c.OfferService.CloseoutResult(ctx, planID)
}

type DashboardBinding struct{ c *core }

func (b DashboardBinding) Summary(ctx context.Context, period dashboard.Period) (dashboard.Report, error) {
	if b.c.Dashboard == nil {
		return dashboard.Report{}, errNotReady
	}
	return b.c.Dashboard.Summary(ctx, period)
}

func (b DashboardBinding) SetThreshold(ctx context.Context, score int) error {
	if b.c.Dashboard == nil {
		return errNotReady
	}
	return b.c.Dashboard.SetThreshold(ctx, score)
}
