package main

// 接受 Offer 后收尾（PRG-21，原型 r7/offer-accept）能停掉的两类后台活动，只作用于这个 Offer 所在的方向。
// 面经采集由 K 自己实现。停的只是排着的任务和定时规则；投递、草稿、资料都留着。

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"cv/internal/apply"
	"cv/internal/followup"
	"cv/internal/store"
)

// greetStopper：BOSS 自动打招呼。一个打招呼任务里可能混着几个方向的岗位，只摘掉这个方向的那几条。
type greetStopper struct{ db *store.DB }

func (greetStopper) Label() string { return "BOSS 直聘自动打招呼" }

func (g greetStopper) Pending(ctx context.Context, targetID int64) ([]string, error) {
	var n int64
	err := g.db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `
SELECT count(*) FROM tasks t, json_each(t.params, '$.items') i
WHERE t.kind = ? AND t.state IN ('queued','waiting_user')
  AND json_extract(i.value, '$.target_id') = ?`, apply.GreetTask, targetID).Scan(&n)
	})
	if err != nil || n == 0 {
		return []string{}, err
	}
	return []string{fmt.Sprintf("排队 %d 个", n)}, nil
}

func (g greetStopper) Stop(ctx context.Context, targetID int64) error {
	now := time.Now().UnixMilli()
	return g.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		rows, err := tx.QueryContext(ctx, `
SELECT id, params FROM tasks WHERE kind = ? AND state IN ('queued','waiting_user')
  AND EXISTS (SELECT 1 FROM json_each(params, '$.items') i WHERE json_extract(i.value, '$.target_id') = ?)`,
			apply.GreetTask, targetID)
		if err != nil {
			return nil, err
		}
		type task struct {
			id     int64
			params string
		}
		var found []task
		for rows.Next() {
			var t task
			if err := rows.Scan(&t.id, &t.params); err != nil {
				rows.Close()
				return nil, err
			}
			found = append(found, t)
		}
		if err := errors.Join(rows.Close(), rows.Err()); err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, t := range found {
			var params map[string]json.RawMessage
			var items []json.RawMessage
			if err := json.Unmarshal([]byte(t.params), &params); err != nil {
				return nil, err
			}
			if err := json.Unmarshal(params["items"], &items); err != nil {
				return nil, err
			}
			kept := items[:0]
			for _, raw := range items {
				var item struct {
					TargetID int64 `json:"target_id"`
				}
				if err := json.Unmarshal(raw, &item); err != nil {
					return nil, err
				}
				if item.TargetID != targetID {
					kept = append(kept, raw)
				}
			}
			if len(kept) == 0 {
				_, err = tx.ExecContext(ctx, `UPDATE tasks SET state = 'canceled', lease_until = NULL, updated_at = ? WHERE id = ?`, now, t.id)
			} else {
				params["items"], _ = json.Marshal(kept)
				next, _ := json.Marshal(params)
				_, err = tx.ExecContext(ctx, `UPDATE tasks SET params = ?, updated_at = ? WHERE id = ?`, string(next), now, t.id)
			}
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "tasks", ID: t.id})
		}
		res, err := tx.ExecContext(ctx, `UPDATE schedules SET enabled = 0, updated_at = ?
WHERE task_kind = ? AND enabled = 1 AND json_extract(params, '$.target_id') = ?`, now, apply.GreetTask, targetID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			changes = append(changes, store.Change{Table: "schedules"})
		}
		return changes, nil
	})
}

// draftStopper：网申草稿。草稿本身留着（状态图里草稿只能往前走），停的是还没填或填到一半等你的网申任务。
type draftStopper struct{ db *store.DB }

func (draftStopper) Label() string { return "网申草稿" }

const draftTasks = `
FROM tasks t JOIN applications a ON a.id = json_extract(t.params, '$.application_id')
WHERE t.kind = ? AND t.state IN ('queued','waiting_user') AND a.status = 'draft' AND a.target_id = ?`

func (d draftStopper) Pending(ctx context.Context, targetID int64) ([]string, error) {
	var n int64
	err := d.db.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(DISTINCT a.id) `+draftTasks, apply.ApplyTask, targetID).Scan(&n)
	})
	if err != nil || n == 0 {
		return []string{}, err
	}
	return []string{fmt.Sprintf("%d 份", n)}, nil
}

func (d draftStopper) Stop(ctx context.Context, targetID int64) error {
	now := time.Now().UnixMilli()
	return d.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		res, err := tx.ExecContext(ctx, `UPDATE tasks SET state = 'canceled', lease_until = NULL, updated_at = ?
WHERE id IN (SELECT t.id `+draftTasks+`)`, now, apply.ApplyTask, targetID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, nil
		}
		return []store.Change{{Table: "tasks"}}, nil
	})
}

var (
	_ followup.Stopper = greetStopper{}
	_ followup.Stopper = draftStopper{}
)
