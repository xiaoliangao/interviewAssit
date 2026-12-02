package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"cv/internal/store/sqlitegen"

	"github.com/pressly/goose/v3"
	"modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

type DB struct {
	Layout Layout

	writer *sql.DB
	reader *sql.DB
	write  *sqlitegen.Queries
	read   *sqlitegen.Queries

	changesMu sync.Mutex
	listeners map[uint64]func(Change)
	nextSub   uint64
	backupMu  sync.Mutex
}

type Change struct {
	Table string `json:"table"`
	ID    int64  `json:"id"`
}

func Open(ctx context.Context, dataDir string) (*DB, error) {
	return OpenWithFault(ctx, dataDir, "", nil)
}

// OpenWithFault 仅在自检指定 SQLite 故障点时装一个写连接观察器。
func OpenWithFault(ctx context.Context, dataDir, point string, hit func(string) error) (_ *DB, err error) {
	layout, err := PrepareLayout(dataDir)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(layout.Database)
	existing := err == nil && info.Size() > 0
	switch {
	case errors.Is(err, fs.ErrNotExist):
		file, err := os.OpenFile(layout.Database, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		if err := file.Close(); err != nil {
			return nil, err
		}
	case err != nil:
		return nil, err
	case !info.Mode().IsRegular():
		return nil, errors.New("app.db 必须是普通文件")
	case info.Mode().Perm() != 0600:
		if err := os.Chmod(layout.Database, 0600); err != nil {
			return nil, err
		}
	}

	if existing {
		// 在改写日志模式或建表之前检查版本。
		disk, err := sql.Open("sqlite", sqliteURL(layout.Database, "mode=ro", "_pragma=busy_timeout(5000)"))
		if err != nil {
			return nil, err
		}
		var hasVersions bool
		var version int64
		err = disk.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'goose_db_version')").Scan(&hasVersions)
		if err == nil && hasVersions {
			err = disk.QueryRowContext(ctx, "SELECT COALESCE(max(version_id), 0) FROM goose_db_version WHERE is_applied = 1").Scan(&version)
		}
		disk.Close()
		if err != nil {
			return nil, fmt.Errorf("检查数据库版本：%w", err)
		}
		if version > latestMigration {
			return nil, fmt.Errorf("数据库版本 %d 高于应用支持的版本 %d，请升级 App", version, latestMigration)
		}
	}

	pragmas := []string{
		"_pragma=busy_timeout(5000)", "_pragma=foreign_keys(1)", "_pragma=synchronous(NORMAL)",
		"_pragma=secure_delete(1)",
	}
	writer, err := sql.Open("sqlite", sqliteURL(layout.Database, append(slices.Clone(pragmas), "_pragma=journal_mode(WAL)", "_txlock=immediate")...))
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			writer.Close()
		}
	}()
	writer.SetMaxOpenConns(1)
	writer.SetMaxIdleConns(1)
	if err = upgrade(ctx, writer, layout, existing, point, hit); err != nil {
		return nil, err
	}

	// mode=ro 与 query_only 同时生效，读池无法绕过写池。
	reader, err := sql.Open("sqlite", sqliteURL(layout.Database, append(pragmas, "mode=ro", "_pragma=query_only(1)")...))
	if err != nil {
		return nil, err
	}
	reader.SetMaxOpenConns(8)
	if err = reader.PingContext(ctx); err != nil {
		reader.Close()
		return nil, err
	}
	db := &DB{
		Layout: layout, writer: writer, reader: reader,
		write: sqlitegen.New(writer), read: sqlitegen.New(reader),
		listeners: make(map[uint64]func(Change)),
	}
	db.cleanBackupStage(ctx)
	return db, nil
}

const latestMigration = 12

func upgrade(ctx context.Context, writer *sql.DB, layout Layout, existing bool, point string, hit func(string) error) error {
	source, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, writer, source, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		return err
	}
	sources := provider.ListSources()
	if sources[len(sources)-1].Version != latestMigration {
		return errors.New("应用内置迁移版本号有误")
	}
	// 先做快照，goose 在旧库没有版本表时也会写入版本表。
	if existing {
		var versionTable bool
		err := writer.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'goose_db_version')").Scan(&versionTable)
		if err != nil {
			return err
		}
		pending := !versionTable
		if versionTable {
			pending, err = provider.HasPending(ctx)
			if err != nil {
				return err
			}
		}
		if pending {
			if err := migrationBackup(ctx, writer, layout, time.Now()); err != nil {
				return fmt.Errorf("迁移前备份失败：%w", err)
			}
		}
	}
	if hit != nil && (point == "migration.mid" || point == "backup.mid") {
		// 写池只有一条物理连接。迁移在第二条 DDL、备份在 VACUUM 开始复制用户表时中断。
		conn, err := writer.Conn(ctx)
		if err != nil {
			return err
		}
		schemaOps := 0
		err = conn.Raw(func(driverConn any) error {
			return driverConn.(sqlite.AuthorizerRegisterer).RegisterAuthorizer(func(op sqlite.AuthorizerActionCode, a, b, dbName, source string) sqlite.AuthorizerReturnCode {
				switch point {
				case "migration.mid":
					if op != sqlite.AuthCreateTable && op != sqlite.AuthAlterTable && op != sqlite.AuthCreateIndex {
						return sqlite.AuthorizerOK
					}
					if a == "goose_db_version" {
						return sqlite.AuthorizerOK
					}
					schemaOps++
					if schemaOps != 2 {
						return sqlite.AuthorizerOK
					}
				case "backup.mid":
					if op != sqlite.AuthInsert || dbName == "" || dbName == "main" || dbName == "temp" || strings.HasPrefix(a, "sqlite_") {
						return sqlite.AuthorizerOK
					}
				}
				if hit(point) != nil {
					return sqlite.AuthorizerDeny
				}
				return sqlite.AuthorizerOK
			})
		})
		conn.Close()
		if err != nil {
			return err
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("数据库迁移失败：%w", err)
	}
	return nil
}

func sqliteURL(path string, params ...string) string {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: strings.Join(params, "&")}
	return u.String()
}

func (db *DB) Close() error {
	return errors.Join(db.reader.Close(), db.writer.Close())
}

// Write 供跨表事务使用。回调只使用传入的 tx，提交后才通知界面。
func (db *DB) Write(ctx context.Context, fn func(*sql.Tx) ([]Change, error)) error {
	tx, err := db.writer.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	changes, err := fn(tx)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	db.publish(changes...)
	return nil
}

// ReadTx 在读连接池上开一个只读事务：回调里的几次查询看到的是同一个时刻的数据（WAL 下的一致快照）。
// 回调只使用传入的 tx；不写，不通知界面。
func (db *DB) ReadTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := db.reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// ErrCheckpointBusy：WAL checkpoint 没能做完（有读事务还占着旧数据），调用方稍后重试。
var ErrCheckpointBusy = errors.New("WAL checkpoint 被占用，稍后重试")

// CheckpointWAL 在写连接上、事务之外做一次 TRUNCATE checkpoint：把 WAL 里的内容写回主文件并清空 WAL，
// 删掉的记忆内容不留在 WAL 文件里（设计「时间、失效和删除」）。没做完返回 ErrCheckpointBusy。
func (db *DB) CheckpointWAL(ctx context.Context) error {
	var busy, logFrames, checkpointed int
	if err := db.writer.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logFrames, &checkpointed); err != nil {
		return err
	}
	if busy != 0 {
		return ErrCheckpointBusy
	}
	return nil
}

// Subscribe 的回调可从不同工作线程调用；回调线程由订阅者负责切换。
func (db *DB) Subscribe(fn func(Change)) (unsubscribe func()) {
	db.changesMu.Lock()
	db.nextSub++
	id := db.nextSub
	db.listeners[id] = fn
	db.changesMu.Unlock()
	return func() {
		db.changesMu.Lock()
		delete(db.listeners, id)
		db.changesMu.Unlock()
	}
}

// Notify 只通知、不写库：给界面报内存里的状态变化（如助手正在整理对话）
func (db *DB) Notify(changes ...Change) { db.publish(changes...) }

func (db *DB) publish(changes ...Change) {
	db.changesMu.Lock()
	listeners := make([]func(Change), 0, len(db.listeners))
	for _, fn := range db.listeners {
		listeners = append(listeners, fn)
	}
	db.changesMu.Unlock()
	for _, change := range changes {
		for _, fn := range listeners {
			fn(change)
		}
	}
}
