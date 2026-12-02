package store

import (
	"context"
	"errors"
	"io/fs"
	"os"
)

const maintenanceBytes = 4 << 20

// Maintain 在队列空闲且达到阈值时压实数据库。返回 false 表示仍有任务或读快照，稍后再试。
func (db *DB) Maintain(ctx context.Context) (bool, error) {
	// 队列领任务也用唯一的写连接，检查之后到压实完成之间不能领到新任务。
	conn, err := db.writer.Conn(ctx)
	if err != nil {
		return false, err
	}
	defer conn.Close()

	var running bool
	var pages, free, size int64
	err = conn.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM tasks WHERE state = 'running'),
		page_count, freelist_count, page_size FROM pragma_page_count, pragma_freelist_count, pragma_page_size`).Scan(&running, &pages, &free, &size)
	if err != nil || running {
		return false, err
	}
	if free*4 > pages || free*size > maintenanceBytes {
		// 大批删除会留下 FTS 段，先合并才能在同一次 VACUUM 中收回新增的空闲页。
		for _, statement := range []string{
			"INSERT INTO jobs_fts(jobs_fts) VALUES('optimize')",
			"INSERT INTO memories_fts(memories_fts) VALUES('optimize')",
			"VACUUM",
		} {
			if _, err := conn.ExecContext(ctx, statement); err != nil {
				return false, err
			}
		}
	} else {
		wal, err := os.Stat(db.Layout.Database + "-wal")
		if errors.Is(err, fs.ErrNotExist) {
			return true, nil
		}
		if err != nil {
			return false, err
		}
		if wal.Size() <= maintenanceBytes {
			return true, nil
		}
	}

	// 老读事务若钉住 WAL，留到下次再截断，避免在此等待它读完。
	var busy, frames, copied int
	if err := conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(PASSIVE)").Scan(&busy, &frames, &copied); err != nil {
		return false, err
	}
	if busy != 0 || frames != copied {
		return false, nil
	}
	err = conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &frames, &copied)
	return err == nil && busy == 0, err
}
