package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/llm"
)

type providerBlock struct {
	Kind      llm.ErrorKind `json:"kind"`
	Model     string        `json:"model"`
	Tasks     []int64       `json:"tasks,omitempty"`
	Recovered bool          `json:"recovered,omitempty"`
	CardReady bool          `json:"card_ready,omitempty"`
}

func isBlocking(kind llm.ErrorKind) bool { return kind == llm.ErrorKey || kind == llm.ErrorBalance }

func providerCardKey(name string) string { return "provider:" + name }

func providerReason(kind llm.ErrorKind) string {
	switch kind {
	case llm.ErrorKey:
		return "密钥无效"
	case llm.ErrorBalance:
		return "余额或可用额度不足"
	default:
		return ""
	}
}

func (s *Service) readBlocked(ctx context.Context) (map[string]providerBlock, error) {
	blocked := make(map[string]providerBlock)
	err := s.readSetting(ctx, blockedKey, &blocked)
	if blocked == nil {
		blocked = make(map[string]providerBlock)
	}
	return blocked, err
}

func (s *Service) checkProvider(ctx context.Context, name string, task *int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return err
	}
	info, found := blocked[name]
	if !found || info.Recovered {
		return nil
	}
	result := &ProviderBlockedError{Provider: name, Kind: info.Kind}
	if task != nil && *task > 0 && !slices.Contains(info.Tasks, *task) {
		info.Tasks = append(info.Tasks, *task)
		blocked[name] = info
		return errors.Join(result, s.putSetting(ctx, blockedKey, blocked))
	}
	return result
}

func (s *Service) blockProvider(ctx context.Context, model llm.ModelRef, used llm.ProviderConfig, epoch uint64, task *int64, cause *llm.ProviderError) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	blockErr := &ProviderBlockedError{Provider: model.Provider, Kind: cause.Kind, Err: cause}
	current, err := s.readProviders()
	if err != nil {
		return errors.Join(blockErr, err)
	}
	if config, exists := current[model.Provider]; !exists || config != used || epoch != s.providerEpoch[model.Provider] {
		// 服务商配置已更新，旧请求的结果不能使新连接停用。
		return nil
	}
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return errors.Join(blockErr, err)
	}
	info := blocked[model.Provider]
	if info.Kind != cause.Kind || info.Recovered {
		info.CardReady = false
	}
	info.Kind, info.Model, info.Recovered = cause.Kind, model.Model, false
	if task != nil && *task > 0 && !slices.Contains(info.Tasks, *task) {
		info.Tasks = append(info.Tasks, *task)
	}
	blocked[model.Provider] = info
	if err := s.putSetting(ctx, blockedKey, blocked); err != nil {
		return errors.Join(blockErr, err)
	}
	err = s.reconcileProvidersLocked(ctx)
	if err != nil {
		s.wakeRecovery()
	}
	return errors.Join(blockErr, err)
}

func (s *Service) createProviderCard(ctx context.Context, name string, kind llm.ErrorKind) error {
	title := name + "不可用，" + providerReason(kind)
	payload, err := json.Marshal(map[string]string{
		"provider": name, "reason": string(kind), "action": "models.settings",
	})
	if err != nil {
		return err
	}
	_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: "system.provider", Title: title, Source: proposals.FromSystem, DedupeKey: providerCardKey(name),
		Items: []proposals.DraftItem{{Summary: title, Payload: payload}},
	})
	return err
}

func (s *Service) recoverProvider(ctx context.Context, name string, used llm.ProviderConfig, epoch uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := s.readProviders()
	if err != nil {
		return err
	}
	if config, exists := current[name]; !exists || config != used || epoch != s.providerEpoch[name] {
		return errors.New("服务商配置已更新，请重新测试连接")
	}
	s.providerEpoch[name]++
	return s.recoverProviderLocked(ctx, name)
}

func (s *Service) recoverProviderLocked(ctx context.Context, name string) error {
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return err
	}
	info, exists := blocked[name]
	if !exists {
		return nil
	}
	if !info.Recovered {
		info.Recovered = true
		// 即使上次出卡片返回错误，也要按已知的去重键撤掉可能已提交的卡片。
		info.CardReady = true
		blocked[name] = info
		if err := s.putSetting(ctx, blockedKey, blocked); err != nil {
			return err
		}
	}
	err = s.reconcileProvidersLocked(ctx)
	if err != nil {
		s.wakeRecovery()
	}
	return err
}

func (s *Service) reconcileProvidersLocked(ctx context.Context) error {
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return err
	}
	var failures error
	var changed bool
	for name, info := range blocked {
		if !info.Recovered {
			if !info.CardReady {
				if err := s.createProviderCard(ctx, name, info.Kind); err != nil {
					failures = errors.Join(failures, err)
					continue
				}
				info.CardReady = true
				blocked[name] = info
				changed = true
			}
			continue
		}
		if info.CardReady {
			if err := s.deps.Withdrawer.Withdraw(ctx, providerCardKey(name)); err != nil {
				failures = errors.Join(failures, err)
			} else {
				info.CardReady = false
				changed = true
			}
		}
		pending := make([]int64, 0, len(info.Tasks))
		for _, id := range info.Tasks {
			task, err := s.deps.DB.TaskByID(ctx, id)
			switch {
			case errors.Is(err, sql.ErrNoRows):
			case err != nil:
				pending = append(pending, id)
				failures = errors.Join(failures, err)
			case task.State == "running":
				// 返回调用错误后，队列才会提交 waiting_user。下一次任务变更会唤醒这里。
				pending = append(pending, id)
			case task.State == "waiting_user":
				if err := s.deps.Queue.Resume(ctx, id); err != nil && !errors.Is(err, sql.ErrNoRows) {
					pending = append(pending, id)
					failures = errors.Join(failures, err)
				}
			}
		}
		changed = changed || len(pending) != len(info.Tasks)
		info.Tasks = pending
		if len(pending) == 0 && !info.CardReady {
			delete(blocked, name)
			changed = true
		} else {
			blocked[name] = info
		}
	}
	if changed {
		failures = errors.Join(failures, s.putSetting(ctx, blockedKey, blocked))
	}
	return failures
}

func (s *Service) wakeRecovery() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) runRecovery(ctx context.Context) {
	defer close(s.done)
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		}
		s.mu.Lock()
		err := s.reconcileProvidersLocked(ctx)
		s.mu.Unlock()
		if err != nil && ctx.Err() == nil {
			_ = s.deps.Log.Log(ctx, "llm-provider-recovery", slog.LevelWarn, "处理服务商系统卡片或恢复任务失败")
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
				s.wakeRecovery()
			}
		}
	}
}
