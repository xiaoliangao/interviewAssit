package page

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func RegistryValues(reg *store.Registry) ValueSource {
	return registryValues{reg: reg}
}

type registryValues struct {
	reg *store.Registry
}

func (r registryValues) Values(ctx context.Context) (map[string]string, error) {
	if r.reg == nil {
		return nil, errors.New("未配置本机登记库")
	}
	return r.reg.Values(ctx)
}

func AttachmentFiles(db *store.DB, dataDir string) FileSource {
	return attachmentFiles{db: db, dataDir: dataDir}
}

type attachmentFiles struct {
	db      *store.DB
	dataDir string
}

func (a attachmentFiles) File(ctx context.Context, id int64) (string, []byte, error) {
	if a.db == nil || a.dataDir == "" || id <= 0 {
		return "", nil, ErrFileRef
	}
	var path string
	err := a.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		path, err = sqlitegen.New(tx).GetPageAttachmentPath(ctx, id)
		return err
	})
	if err != nil {
		return "", nil, operationError{"找不到本机附件", err}
	}
	if filepath.IsAbs(path) {
		var err error
		path, err = filepath.Rel(a.dataDir, path)
		if err != nil {
			return "", nil, errors.New("附件不在数据目录内")
		}
	}
	path = filepath.Clean(path)
	if !filepath.IsLocal(path) || path == "." || !strings.EqualFold(filepath.Ext(path), ".pdf") {
		return "", nil, errors.New("附件需要是数据目录内的 PDF")
	}
	root, err := os.OpenRoot(a.dataDir)
	if err != nil {
		return "", nil, operationError{"打开附件数据目录失败", err}
	}
	defer root.Close()
	file, err := root.Open(path)
	if err != nil {
		return "", nil, operationError{"打开本机附件失败", err}
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return "", nil, errors.New("需要本机普通 PDF 文件")
	}
	pdf, err := io.ReadAll(file)
	if err != nil {
		return "", nil, operationError{"读取本机附件失败", err}
	}
	return filepath.Base(path), pdf, nil
}
