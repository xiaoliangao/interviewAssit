package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"cv/internal/store/sqlitegen"
)

const snapshotStagePrefix = ".snapshot-"

type SnapshotInput struct {
	ApplicationID   int64
	Kind            string
	Origin          string
	Body            []byte
	RedactedText    []byte
	TypstSource     []byte
	TemplateVersion string
	EngineVersion   string
}

func (db *DB) SaveSnapshot(ctx context.Context, in SnapshotInput) (sqlitegen.Snapshot, error) {
	if err := ctx.Err(); err != nil {
		return sqlitegen.Snapshot{}, err
	}
	if in.Origin == "" {
		in.Origin = "generated"
	}
	hash, path, err := db.Layout.writeSnapshot(in.Body)
	if err != nil {
		return sqlitegen.Snapshot{}, err
	}
	var textPath, sourcePath string
	if in.RedactedText != nil {
		_, textPath, err = db.Layout.writeSnapshot(in.RedactedText)
		if err != nil {
			return sqlitegen.Snapshot{}, err
		}
	}
	if in.TypstSource != nil {
		_, sourcePath, err = db.Layout.writeSnapshot(in.TypstSource)
		if err != nil {
			return sqlitegen.Snapshot{}, err
		}
	}
	row, err := db.write.InsertSnapshot(ctx, sqlitegen.InsertSnapshotParams{
		ApplicationID: in.ApplicationID, Kind: in.Kind, Origin: in.Origin, Sha256: hash, Path: path,
		TextPath: NullString(textPath), SourcePath: NullString(sourcePath),
		TemplateVersion: NullString(in.TemplateVersion), EngineVersion: NullString(in.EngineVersion),
		CreatedAt: time.Now().UnixMilli(),
	})
	if err == nil {
		db.publish(Change{Table: "snapshots", ID: row.ID})
	}
	return row, err
}

func (db *DB) ListSnapshots(ctx context.Context, applicationID int64, kind string) ([]sqlitegen.Snapshot, error) {
	return db.read.ListSnapshots(ctx, sqlitegen.ListSnapshotsParams{ApplicationID: applicationID, Kind: kind})
}

func (layout Layout) writeSnapshot(data []byte) (string, string, error) {
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	path := filepath.Join(layout.Snapshots, hash)
	existing := func() error {
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Mode().Perm() != 0400 {
			return errors.New("快照内容地址已被其他文件占用")
		}
		return nil
	}
	if err := existing(); err == nil {
		return hash, filepath.Join("snapshots", hash), nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", "", err
	}
	file, err := os.CreateTemp(layout.Snapshots, snapshotStagePrefix)
	if err != nil {
		return "", "", err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		return "", "", errors.Join(err, file.Close())
	}
	if err := file.Chmod(0400); err != nil {
		return "", "", errors.Join(err, file.Close())
	}
	if err := errors.Join(file.Sync(), file.Close()); err != nil {
		return "", "", err
	}
	// Link 只在地址不存在时发布，两个写入同时完成也不会覆盖旧文件。
	if err := os.Link(file.Name(), path); err != nil {
		if !errors.Is(err, fs.ErrExist) {
			return "", "", err
		}
		if err := existing(); err != nil {
			return "", "", err
		}
	}
	return hash, filepath.Join("snapshots", hash), nil
}
