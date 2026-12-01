package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const WatchCard = "jobs.watch"

type WatchPayload struct {
	CompanyID int64   `json:"company_id"`
	JobIDs    []int64 `json:"job_ids"`
	Reason    string  `json:"reason"`
}

type watchItems struct {
	DedupeKey string           `json:"dedupe_key"`
	Items     []proposals.Item `json:"items"`
}

// mergeWatch 和岗位写入共用事务，才能防止漏卡及同日重复。条目沿用确认卡片的存储格式。
func mergeWatch(ctx context.Context, q *sqlitegen.Queries, companyID int64, company string, taskID int64,
	now time.Time, reason string, ids []int64) (store.Change, error) {
	key := fmt.Sprintf("%s:%d:%s", WatchCard, companyID, now.Format("2006-01-02"))
	saved := watchItems{DedupeKey: key}
	old, err := q.JobsWatchByKey(ctx, key)
	switch {
	case err == nil:
		if err := json.Unmarshal([]byte(old.Items), &saved); err != nil {
			return store.Change{}, err
		}
	case !errors.Is(err, sql.ErrNoRows):
		return store.Change{}, err
	}

	payload := WatchPayload{CompanyID: companyID, Reason: reason}
	index := len(saved.Items)
	for i, item := range saved.Items {
		var existing WatchPayload
		if err := json.Unmarshal(item.Payload, &existing); err != nil {
			return store.Change{}, err
		}
		if existing.Reason == reason {
			index, payload = i, existing
			break
		}
	}
	count := len(payload.JobIDs)
	payload.JobIDs = append(payload.JobIDs, ids...)
	slices.Sort(payload.JobIDs)
	payload.JobIDs = slices.Compact(payload.JobIDs)
	if len(payload.JobIDs) == count {
		return store.Change{}, nil
	}
	summary := "有新岗位"
	if reason == "deadline" {
		summary = "网申即将截止"
	}
	raw, _ := json.Marshal(payload)
	item := proposals.Item{Summary: fmt.Sprintf("%s（%d 条）", summary, len(payload.JobIDs)), Payload: raw, Checked: true}
	if index == len(saved.Items) {
		saved.Items = append(saved.Items, item)
	} else {
		saved.Items[index] = item
	}
	if old.Status != "pending" {
		// 同一天有新消息时重开原卡，已知悉的同一批岗位不会再打开卡片。
		for i := range saved.Items {
			saved.Items[i].Checked, saved.Items[i].Edited, saved.Items[i].Result = true, false, nil
		}
	}
	data, err := json.Marshal(saved)
	if err != nil {
		return store.Change{}, err
	}
	if old.ID != 0 {
		err := q.JobsRefreshWatch(ctx, sqlitegen.JobsRefreshWatchParams{ID: old.ID, Items: string(data), NowMs: now.UnixMilli()})
		return store.Change{Table: "proposals", ID: old.ID}, err
	}
	card, err := q.InsertProposal(ctx, sqlitegen.InsertProposalParams{
		Kind: WatchCard, Title: fmt.Sprintf("%s · 岗位动态", company), Items: string(data),
		Source: string(proposals.FromTask), SourceID: timestamp(taskID), NowMs: now.UnixMilli(),
	})
	return store.Change{Table: "proposals", ID: card.ID}, err
}
