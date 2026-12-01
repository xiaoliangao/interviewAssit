package main

// 第 10、11 步给界面的绑定：日程与护盾（P）、待处理里进度卡片的预览和补录（P）、Offer 与进度页（O）、
// 备面与模拟面试（I）、面经与题库（K）。时间一律 Unix 毫秒。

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
	"cv/internal/interview"
	"cv/internal/library"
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
	return recognizeText(raw)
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

// shieldPaused 记着后台是不是护盾暂停的：护盾关了只恢复自己停的，你原来就暂停的不动。
var shieldPaused struct {
	sync.Mutex
	byShield bool
}

// watchShield 把护盾的开关接到宿主：通知静音（notifier 自己查）、后台暂停、托盘去掉消息内容、界面换护盾页。
func watchShield(c *core) (off func()) {
	if c.Progress == nil {
		return func() {}
	}
	apply := func(st followup.ShieldState) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		shieldPaused.Lock()
		if st.On && !shieldPaused.byShield {
			if status, err := c.Queue.Status(ctx); err == nil && !status.PausedAll {
				if err := c.Queue.SetPausedAll(ctx, true); err == nil {
					shieldPaused.byShield = true
				}
			}
		} else if !st.On && shieldPaused.byShield {
			if err := c.Queue.SetPausedAll(ctx, false); err == nil {
				shieldPaused.byShield = false
			}
		}
		shieldPaused.Unlock()
		_ = shieldChanged.Broadcast(st)
		scheduleTrayRefresh()
	}
	trayShield = func(ctx context.Context) (bool, func()) {
		st, err := c.Progress.State(ctx)
		on := err == nil && st.On
		return on, func() {
			ctx := context.Background()
			var err error
			if on {
				err = c.Progress.End(ctx)
			} else {
				err = c.Progress.Start(ctx, time.Now().Add(time.Hour))
			}
			if err != nil {
				logf("面试护盾：%v", err)
			}
		}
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

// ---- 备面与文字模拟面试（I） ----

// interviewSentence 是文字模拟里面试官一句一句出来（Turn 还没返回就先显示）。
type InterviewSentence struct {
	InterviewID int64 `json:"interview_id"`
	followup.Sentence
}

var interviewSentence = mygo.NewEvent[InterviewSentence]("interview:sentence")

type InterviewsBinding struct{ c *core }

func (b InterviewsBinding) s() (*interview.Service, error) {
	if b.c.Interview == nil {
		return nil, errNotReady
	}
	return b.c.Interview, nil
}

func (b InterviewsBinding) Upcoming(ctx context.Context, fromMs, untilMs int64) ([]interview.ScheduleItem, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Upcoming(ctx, fromMs, untilMs)
	if out == nil {
		out = []interview.ScheduleItem{}
	}
	return out, err
}

func (b InterviewsBinding) EnqueueBrief(ctx context.Context, applicationID int64, interviewID *int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.EnqueueBrief(ctx, applicationID, interviewID)
}

func (b InterviewsBinding) Brief(ctx context.Context, applicationID int64) (*interview.Brief, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Brief(ctx, applicationID)
}

func (b InterviewsBinding) Consistency(ctx context.Context, applicationID int64) ([]interview.Difference, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Consistency(ctx, applicationID)
	if out == nil {
		out = []interview.Difference{}
	}
	return out, err
}

func (b InterviewsBinding) Prepare(ctx context.Context, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Prepare(ctx, opts)
}

func (b InterviewsBinding) Estimate(ctx context.Context, id int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.EstimateMicroCNY(ctx, id)
}

// Turn 交一段打字回答（空回答开场）；面试官的句子边出边发 interview:sentence。
func (b InterviewsBinding) Turn(ctx context.Context, id int64, answer followup.Answer) (followup.TurnResult, error) {
	s, err := b.s()
	if err != nil {
		return followup.TurnResult{}, err
	}
	return s.Turn(ctx, id, answer, func(sentence followup.Sentence) error {
		_ = interviewSentence.Broadcast(InterviewSentence{InterviewID: id, Sentence: sentence})
		return nil
	})
}

func (b InterviewsBinding) SwitchToText(ctx context.Context, id int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.SwitchToText(ctx, id)
}

func (b InterviewsBinding) Coverage(ctx context.Context, id int64) ([]interview.CoverageItem, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Coverage(ctx, id)
	if out == nil {
		out = []interview.CoverageItem{}
	}
	return out, err
}

func (b InterviewsBinding) End(ctx context.Context, id int64, reason string) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.End(ctx, id, reason)
}

func (b InterviewsBinding) Transcript(ctx context.Context, id int64) (interview.Transcript, error) {
	s, err := b.s()
	if err != nil {
		return interview.Transcript{}, err
	}
	return s.Transcript(ctx, id)
}

func (b InterviewsBinding) Review(ctx context.Context, id int64) (*interview.Review, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Review(ctx, id)
}

func (b InterviewsBinding) Practice(ctx context.Context, id int64, index int, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Practice(ctx, id, index, opts)
}

// PracticeQuestion 是面经题目页的「练习此题」：用题库里这道题开一场单题练习。
func (b InterviewsBinding) PracticeQuestion(ctx context.Context, applicationID, questionID int64, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.PracticeQuestion(ctx, applicationID, questionID, opts)
}

// Mocks 是面试页「模拟记录」：新到旧。
func (b InterviewsBinding) Mocks(ctx context.Context) ([]interview.MockRecord, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Mocks(ctx)
	if out == nil {
		out = []interview.MockRecord{}
	}
	return out, err
}

func (b InterviewsBinding) SaveRecap(ctx context.Context, id int64, recap followup.Recap) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.SaveRecap(ctx, id, recap)
}

func (b InterviewsBinding) Recap(ctx context.Context, id int64) (*followup.Recap, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Recap(ctx, id)
}

func (b InterviewsBinding) CaptureFact(ctx context.Context, id int64, claimCode, quote string) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.CaptureFact(ctx, id, claimCode, quote)
}

// ---- 面经与题库（K） ----

type LibraryBinding struct{ c *core }

func (b LibraryBinding) s() (*library.Service, error) {
	if b.c.Library == nil {
		return nil, errNotReady
	}
	return b.c.Library, nil
}

func (b LibraryBinding) Applications(ctx context.Context, targetID int64) ([]library.ApplicationSummary, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.ListApplications(ctx, targetID)
	if out == nil {
		out = []library.ApplicationSummary{}
	}
	return out, err
}

func (b LibraryBinding) Brief(ctx context.Context, applicationID int64) (library.ApplicationBrief, error) {
	s, err := b.s()
	if err != nil {
		return library.ApplicationBrief{}, err
	}
	return s.Brief(ctx, applicationID)
}

func (b LibraryBinding) PersonalNotes(ctx context.Context, applicationID int64) ([]library.PersonalNote, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.PersonalNotes(ctx, applicationID)
	if out == nil {
		out = []library.PersonalNote{}
	}
	return out, err
}

func (b LibraryBinding) ImportPersonal(ctx context.Context, applicationID int64, raw string) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.ImportPersonal(ctx, applicationID, raw)
}

func (b LibraryBinding) Refresh(ctx context.Context, applicationID int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Refresh(ctx, applicationID)
}

func (b LibraryBinding) Question(ctx context.Context, id int64) (library.QuestionDetail, error) {
	s, err := b.s()
	if err != nil {
		return library.QuestionDetail{}, err
	}
	return s.Question(ctx, id)
}

func (b LibraryBinding) Questions(ctx context.Context, filter library.QuestionFilter) ([]library.QuestionDetail, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.ListQuestions(ctx, filter)
	if out == nil {
		out = []library.QuestionDetail{}
	}
	return out, err
}

func (b LibraryBinding) Groups(ctx context.Context) ([]library.QuestionGroup, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.QuestionGroups(ctx)
	if out == nil {
		out = []library.QuestionGroup{}
	}
	return out, err
}

func (b LibraryBinding) AddQuestion(ctx context.Context, input library.QuestionInput) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.AddQuestion(ctx, input)
}

func (b LibraryBinding) UpdateQuestion(ctx context.Context, id int64, input library.QuestionInput) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.UpdateQuestion(ctx, id, input)
}

func (b LibraryBinding) DeleteQuestion(ctx context.Context, id int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.DeleteQuestion(ctx, id)
}

func (b LibraryBinding) MarkWeak(ctx context.Context, ids []int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.MarkWeak(ctx, ids)
}

func (b LibraryBinding) AddAnswer(ctx context.Context, input library.AnswerInput) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.AddAnswer(ctx, input)
}
