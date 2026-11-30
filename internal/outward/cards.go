package outward

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type unknownChoice struct {
	ActionID int64 `json:"action_id"`
	Sent     bool  `json:"sent"`
}

type platformChoice struct {
	Platform string             `json:"platform"`
	Kind     string             `json:"kind"`
	PauseID  string             `json:"pause_id"`
	Tasks    []tasks.TaskStatus `json:"tasks"`
	Expected string             `json:"expected,omitempty"`
	Outline  string             `json:"outline,omitempty"`
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	resume := proposals.Handler{Execute: s.resumeCard}
	return map[string]proposals.Handler{
		CardUnknown:   {Exclusive: true, Execute: s.resolveCard},
		CardBlocked:   resume,
		CardStructure: resume,
	}
}

func (s *Service) resolveCard(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var input unknownChoice
	if err := json.Unmarshal(item.Payload, &input); err != nil || input.ActionID <= 0 {
		return proposals.Execution{}, errors.New("结果核实条目无效")
	}
	action, changes, err := s.resolveTx(ctx, tx, input.ActionID, input.Sent)
	if err != nil {
		return proposals.Execution{}, err
	}
	message := "已记为取消"
	if action.State == Confirmed {
		message = "已记为确认发出"
	}
	return proposals.Execution{Message: message, Changes: changes}, nil
}

func (s *Service) resumeCard(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var input platformChoice
	if err := json.Unmarshal(item.Payload, &input); err != nil || input.Platform == "" || input.PauseID == "" || s.queue == nil {
		return proposals.Execution{}, errors.New("平台恢复条目无效")
	}
	changes, err := s.queue.ResumePlatformTx(ctx, tx, input.Platform, input.PauseID)
	return proposals.Execution{Message: "已恢复平台任务", Changes: changes}, err
}

// Recover 在队列恢复租约后运行。卡片单独提交，因此重启时也补上已落库但还没出的卡片。
func (s *Service) Recover(ctx context.Context) error {
	var recovered []sqlitegen.OutwardAction
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		recovered, err = sqlitegen.New(tx).RecoverOutwardActions(ctx, s.now().UnixMilli())
		changes := make([]store.Change, 0, len(recovered))
		for _, row := range recovered {
			changes = append(changes, actionChange(row.ID))
		}
		return changes, err
	})
	if err != nil {
		return err
	}
	for _, row := range recovered {
		s.logState(ctx, asAction(row))
	}
	s.cardMu.Lock()
	defer s.cardMu.Unlock()
	return errors.Join(s.makeUnknownCards(ctx, 0), s.makePlatformCards(ctx))
}

func (s *Service) makeUnknownCards(ctx context.Context, actionID int64) error {
	if s.proposals == nil {
		return nil
	}
	var rows []sqlitegen.OutwardAction
	if err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = sqlitegen.New(tx).MissingOutwardCards(ctx, actionID)
		return err
	}); err != nil {
		return err
	}
	for _, row := range rows {
		action := asAction(row)
		sent, err := json.Marshal(unknownChoice{ActionID: action.ID, Sent: true})
		if err != nil {
			return err
		}
		unsent, err := json.Marshal(unknownChoice{ActionID: action.ID, Sent: false})
		if err != nil {
			return err
		}
		_, err = s.proposals.Create(ctx, proposals.Draft{
			Kind: CardUnknown, Title: unknownTitle(action), DedupeKey: fmt.Sprintf("%s:%d", CardUnknown, action.ID),
			Source: proposals.FromTask, SourceID: action.TaskID,
			Items: []proposals.DraftItem{
				{Summary: "确认已发出", Payload: sent},
				{Summary: "确认没发出", Payload: unsent},
			},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func unknownTitle(action Action) string {
	label := "对外动作"
	switch action.Kind {
	case Greet:
		label = "打招呼"
	case Apply:
		label = "投递"
	case Chat:
		label = "发送消息"
	case SendResume:
		label = "发送简历"
	}
	// 卡片只显示已知格式的本地编号，避免引用字段中的站点原文或个人信息。
	target := fmt.Sprintf("动作 #%d", action.ID)
	if table, key, ok := strings.Cut(action.TargetRef, "/"); ok {
		switch table {
		case "jobs", "chats", "applications":
			if id, err := strconv.ParseInt(key, 10, 64); err == nil && id > 0 {
				target = fmt.Sprintf("%s/%d", table, id)
			}
		}
	}
	return fmt.Sprintf("%s · %s 结果不明", label, target)
}

func (s *Service) makePlatformCards(ctx context.Context) error {
	if s.queue == nil || s.proposals == nil {
		return nil
	}
	notices, err := s.queue.PlatformNotices(ctx)
	if err != nil {
		return err
	}
	for _, notice := range notices {
		kind, option := CardBlocked, "已完成验证"
		platform := notice.Platform
		if platform == "boss" {
			platform = "BOSS 直聘"
		}
		title := platform + "出现" + browser.BlockedLabel(notice.Kind)
		if notice.Card == "structure" {
			kind, option = CardStructure, "已处理，恢复"
			title = platform + "页面结构不符"
		}
		key := kind + ":" + notice.PauseID
		var exists bool
		err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			exists, err = sqlitegen.New(tx).HasPlatformPauseCard(ctx, sqlitegen.HasPlatformPauseCardParams{
				Kind: kind, DedupeKey: key,
			})
			return err
		})
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		raw, err := json.Marshal(platformChoice{
			Platform: notice.Platform, Kind: notice.Kind, PauseID: notice.PauseID, Tasks: notice.Tasks,
			Expected: notice.Expected, Outline: notice.Outline,
		})
		if err != nil {
			return err
		}
		_, err = s.proposals.Create(ctx, proposals.Draft{
			Kind: kind, Title: title, DedupeKey: key, Source: proposals.FromTask, SourceID: notice.SourceTask,
			Items: []proposals.DraftItem{{Summary: option, Payload: raw}},
		})
		if err != nil {
			return err
		}
	}
	return nil
}
