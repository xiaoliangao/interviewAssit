package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

var _ redact.Store = (*DB)(nil)
var _ redact.Registry = (*Registry)(nil)

func (db *DB) Load(ctx context.Context, scope redact.Scope) ([]redact.Entry, error) {
	rows, err := db.read.ListPlaceholders(ctx, sqlitegen.ListPlaceholdersParams{
		ScopeKind: string(scope.Kind), ScopeID: scope.ID,
	})
	if err != nil {
		return nil, err
	}
	entries := make([]redact.Entry, 0, len(rows))
	for _, row := range rows {
		entries = append(entries, redact.Entry{
			Token: row.Token, Category: row.Category, Plain: row.Plain.String,
			RegistryKey: row.RegistryKey.String, Sealed: row.Sealed,
		})
	}
	return entries, nil
}

func (db *DB) Save(ctx context.Context, scope redact.Scope, entry redact.Entry) error {
	var sealed []byte
	if len(entry.Sealed) > 0 {
		sealed = entry.Sealed
	}
	id, err := db.write.InsertPlaceholder(ctx, sqlitegen.InsertPlaceholderParams{
		ScopeKind: string(scope.Kind), ScopeID: scope.ID, Token: entry.Token, Category: entry.Category,
		Plain: NullString(entry.Plain), RegistryKey: NullString(entry.RegistryKey), Sealed: sealed,
		CreatedAt: time.Now().UnixMilli(),
	})
	if err == nil {
		db.publish(Change{Table: "placeholder_map", ID: id})
	}
	return err
}

type Registry struct {
	db     *DB
	sealer redact.Sealer
}

func (db *DB) Registry(sealer redact.Sealer) *Registry {
	return &Registry{db: db, sealer: sealer}
}

func (r *Registry) Values(ctx context.Context) (map[string]string, error) {
	rows, err := r.db.read.ListRegistryFields(ctx)
	if err != nil {
		return nil, err
	}
	values := make(map[string]string, len(rows))
	for _, row := range rows {
		value := row.Value
		if row.Encrypted != 0 {
			if r.sealer == nil {
				return nil, errors.New("缺少主密钥")
			}
			value, err = r.sealer.Open(value)
			if err != nil {
				return nil, fmt.Errorf("无法解密登记字段 %q，请重新填写", row.Key)
			}
		}
		values[row.Key] = string(value)
	}
	return values, nil
}

func (r *Registry) Put(ctx context.Context, key, value, source string) error {
	if r.sealer == nil {
		return errors.New("缺少主密钥")
	}
	// 所有新登记值都加密，避免新增字段绕过某一组敏感键的名单。
	sealed, err := r.sealer.Seal([]byte(value))
	if err != nil {
		return err
	}
	_, err = r.db.write.PutRegistryField(ctx, sqlitegen.PutRegistryFieldParams{
		Key: key, Value: sealed, Encrypted: 1, Source: NullString(source), UpdatedAt: time.Now().UnixMilli(),
	})
	if err == nil {
		r.db.publish(Change{Table: "registry_fields"})
	}
	return err
}

// ---- 在调用方的事务里读写登记库（第 7 步：确认建档、教育重排要和经历库一起提交）----
// 调用方用 db.Write，回调里返回的变更要带上 Change{Table: "registry_fields"}（删除、改名还有 "placeholder_map"）。

// ValuesTx 同 Values，但在给定的事务里读。
func (r *Registry) ValuesTx(ctx context.Context, tx *sql.Tx) (map[string]string, error) {
	rows, err := sqlitegen.New(tx).ListRegistryFields(ctx)
	if err != nil {
		return nil, err
	}
	values := make(map[string]string, len(rows))
	for _, row := range rows {
		value, err := r.open(row.Key, row.Value, row.Encrypted)
		if err != nil {
			return nil, err
		}
		values[row.Key] = string(value)
	}
	return values, nil
}

// EducationTx 在同一份快照中读取用于求职的教育资料。
func (r *Registry) EducationTx(ctx context.Context, tx *sql.Tx) (map[string]string, error) {
	// 登记支持十个教育槽位。只读招呼语会使用的字段，避免解密无关身份信息。
	rows, err := tx.QueryContext(ctx, `SELECT key, value, encrypted FROM registry_fields
		WHERE key GLOB 'edu[[][0-9]].degree' OR key GLOB 'edu[[][0-9]].major' OR key GLOB 'edu[[][0-9]].end'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	values := make(map[string]string)
	for rows.Next() {
		var key string
		var value []byte
		var encrypted int64
		if err := rows.Scan(&key, &value, &encrypted); err != nil {
			return nil, err
		}
		plain, err := r.open(key, value, encrypted)
		if err != nil {
			return nil, err
		}
		values[key] = string(plain)
	}
	return values, rows.Err()
}

// PutTx 同 Put（一律加密），但在给定的事务里写。
func (r *Registry) PutTx(ctx context.Context, tx *sql.Tx, key, value, source string) error {
	if r.sealer == nil {
		return errors.New("缺少主密钥")
	}
	sealed, err := r.sealer.Seal([]byte(value))
	if err != nil {
		return err
	}
	_, err = sqlitegen.New(tx).PutRegistryField(ctx, sqlitegen.PutRegistryFieldParams{
		Key: key, Value: sealed, Encrypted: 1, Source: NullString(source), UpdatedAt: time.Now().UnixMilli(),
	})
	return err
}

// DeleteTx 删掉一个登记字段。历史对话里指向它的占位符改成加密存这个值（和「别人的个人信息」同一种存法），
// 这样旧消息照样能还原，编号也不会被新值占用。字段不存在返回 sql.ErrNoRows。
func (r *Registry) DeleteTx(ctx context.Context, tx *sql.Tx, key string) error {
	q := sqlitegen.New(tx)
	row, err := q.GetRegistryField(ctx, key)
	if err != nil {
		return err
	}
	sealed := row.Value
	if row.Encrypted == 0 {
		if r.sealer == nil {
			return errors.New("缺少主密钥")
		}
		if sealed, err = r.sealer.Seal(row.Value); err != nil {
			return err
		}
	}
	if err := q.SealRegistryPlaceholders(ctx, sqlitegen.SealRegistryPlaceholdersParams{Sealed: sealed, Key: sql.NullString{String: key, Valid: true}}); err != nil {
		return err
	}
	_, err = q.DeleteRegistryField(ctx, key)
	return err
}

// RenameTx 把一个登记字段改名（教育重排：edu[2].school → edu[1].school），值、来源、时间原样搬，
// 指向它的占位符跟着改。新键已存在时报错，调用方按顺序挪。
func (r *Registry) RenameTx(ctx context.Context, tx *sql.Tx, from, to string) error {
	q := sqlitegen.New(tx)
	row, err := q.GetRegistryField(ctx, from)
	if err != nil {
		return err
	}
	if err := q.InsertRegistryField(ctx, sqlitegen.InsertRegistryFieldParams{
		Key: to, Value: row.Value, Encrypted: row.Encrypted, Source: row.Source, UpdatedAt: row.UpdatedAt,
	}); err != nil {
		return fmt.Errorf("登记字段 %q 已存在或无法写入：%w", to, err)
	}
	if err := q.MoveRegistryPlaceholders(ctx, sqlitegen.MoveRegistryPlaceholdersParams{
		ToKey: sql.NullString{String: to, Valid: true}, FromKey: sql.NullString{String: from, Valid: true},
	}); err != nil {
		return err
	}
	_, err = q.DeleteRegistryField(ctx, from)
	return err
}

func (r *Registry) open(key string, value []byte, encrypted int64) ([]byte, error) {
	if encrypted == 0 {
		return value, nil
	}
	if r.sealer == nil {
		return nil, errors.New("缺少主密钥")
	}
	plain, err := r.sealer.Open(value)
	if err != nil {
		return nil, fmt.Errorf("无法解密登记字段 %q，请重新填写", key)
	}
	return plain, nil
}
