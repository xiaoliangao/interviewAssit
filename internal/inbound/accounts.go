package inbound

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/net/idna"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type Account struct {
	ID        int64  `json:"id"`
	Address   string `json:"address"`
	IMAPHost  string `json:"imap_host"`
	SyncedAt  *int64 `json:"synced_at"`
	LastError string `json:"last_error"`
}

type AccountInput struct {
	Provider string `json:"provider"` // qq、163、gmail、custom
	Address  string `json:"address"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	AuthCode string `json:"auth_code"`
}

var presets = map[string]string{"qq": "imap.qq.com", "163": "imap.163.com", "gmail": "imap.gmail.com"}

var (
	errNotFound       = errors.New("邮箱账号不存在")
	errAccountChanged = errors.New("邮箱账号已变更")
	errReadSecret     = errors.New("无法读取邮箱授权码，请重新添加账号")
	errWriteSecret    = errors.New("无法更新本机邮箱授权码")
)

func accountInput(in AccountInput) (address, host, code string, err error) {
	address = strings.ToLower(strings.TrimSpace(in.Address))
	parsed, e := mail.ParseAddress(address)
	if e != nil || parsed.Address != address || !strings.Contains(address, "@") {
		return "", "", "", errors.New("请输入完整的邮箱地址")
	}
	host = strings.TrimSpace(in.Host)
	port := in.Port
	switch in.Provider {
	case "qq", "163", "gmail":
		host, port = presets[in.Provider], 993
	case "custom", "":
		if port == 0 {
			port = 993
		}
		host, e = idna.Lookup.ToASCII(host)
		if e != nil || strings.HasPrefix(host, ".") || strings.HasSuffix(host, ".") ||
			!strings.Contains(host, ".") || strings.ContainsAny(host, ":/@?#%") ||
			strings.ContainsFunc(host, unicode.IsSpace) || port < 1 || port > 65535 {
			return "", "", "", errors.New("请输入有效的 IMAP 主机和 TLS 端口")
		}
	default:
		return "", "", "", errors.New("不支持此邮箱预设")
	}
	code = strings.TrimSpace(in.AuthCode)
	if in.Provider == "gmail" {
		code = strings.ReplaceAll(code, " ", "")
	}
	if code == "" || strings.ContainsAny(code, "\r\n\x00") {
		return "", "", "", errors.New("请输入邮箱授权码或应用专用密码")
	}
	return address, net.JoinHostPort(strings.ToLower(host), strconv.Itoa(port)), code, nil
}

func (s *Service) ListAccounts(ctx context.Context) ([]Account, error) {
	accounts := []Account{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).InboundAccounts(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			account := Account{ID: row.ID, Address: row.Address, IMAPHost: row.ImapHost, LastError: row.LastError}
			if row.SyncedAt.Valid {
				account.SyncedAt = &row.SyncedAt.Int64
			}
			accounts = append(accounts, account)
		}
		return nil
	})
	return accounts, err
}

func (s *Service) AddAccount(ctx context.Context, in AccountInput) (Account, error) {
	address, host, code, err := accountInput(in)
	if err != nil {
		return Account{}, err
	}
	if s.deps.Secrets == nil {
		return Account{}, errWriteSecret
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	conn, _, err := s.openInbox(ctx, address, host, code)
	if err != nil {
		return Account{}, err
	}
	conn.close()

	s.accountsMu.Lock()
	defer s.accountsMu.Unlock()
	secretKey := accountSecretKey(address)
	var old json.RawMessage
	var saved bool
	now := s.deps.Now().UnixMilli()
	var row sqlitegen.MailAccount
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var err error
		row, err = q.InboundInsertAccount(ctx, sqlitegen.InboundInsertAccountParams{
			Address: address, ImapHost: host, CreatedAt: now, UpdatedAt: now,
		})
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errors.New("此邮箱账号已添加")
		}
		if err != nil {
			return nil, err
		}
		value, _ := json.Marshal(code)
		old, err = s.replaceSecret(secretKey, value)
		saved = err == nil
		return []store.Change{{Table: "mail_accounts", ID: row.ID}}, err
	})
	if err != nil && saved {
		_, restoreErr := s.replaceSecret(secretKey, old)
		err = errors.Join(err, restoreErr)
	}
	if err != nil {
		return Account{}, err
	}
	return Account{ID: row.ID, Address: row.Address, IMAPHost: row.ImapHost}, nil
}

func (s *Service) DeleteAccount(ctx context.Context, id int64) error {
	if s.deps.Secrets == nil {
		return errWriteSecret
	}
	s.accountsMu.Lock()
	defer s.accountsMu.Unlock()
	var key string
	var old json.RawMessage
	var saved bool
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.InboundAccount(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		ids, err := q.InboundDetachMessages(ctx, sql.NullInt64{Int64: id, Valid: true})
		if err != nil {
			return nil, err
		}
		if err := q.InboundDeleteSetting(ctx, accountErrorKey(id)); err != nil {
			return nil, err
		}
		if err := q.InboundDeleteAccount(ctx, id); err != nil {
			return nil, err
		}
		key = accountSecretKey(row.Address)
		old, err = s.replaceSecret(key, nil)
		saved = err == nil
		changes := []store.Change{{Table: "mail_accounts", ID: id}}
		for _, id := range ids {
			changes = append(changes, store.Change{Table: "messages", ID: id})
		}
		return changes, err
	})
	if err != nil && saved {
		_, restoreErr := s.replaceSecret(key, old)
		return errors.Join(err, restoreErr)
	}
	return err
}

func (s *Service) CollectNow(ctx context.Context, id int64) (int64, error) {
	if s.deps.Queue == nil {
		return 0, errors.New("收信任务队列未配置")
	}
	var task tasks.Task
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		row, err := sqlitegen.New(tx).InboundAccount(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		raw, _ := json.Marshal(mailParams{AccountID: id, Address: row.Address, CreatedAt: row.CreatedAt})
		task, err = s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: mailTask, Platform: "imap", Params: raw})
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
	return task.ID, err
}

func (s *Service) replaceSecret(key string, value json.RawMessage) (json.RawMessage, error) {
	var old json.RawMessage
	err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		old = fields[key]
		if value == nil {
			delete(fields, key)
		} else {
			fields[key] = value
		}
		return nil
	})
	if err != nil {
		return nil, errWriteSecret
	}
	return old, nil
}

func (s *Service) authCode(address string) (string, error) {
	if s.deps.Secrets == nil {
		return "", errReadSecret
	}
	fields, err := s.deps.Secrets.Read()
	var code string
	if err != nil || json.Unmarshal(fields[accountSecretKey(address)], &code) != nil || code == "" {
		return "", errReadSecret
	}
	return code, nil
}

func addressHash(address string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ToLower(address))))
}
func accountSecretKey(address string) string { return "inbound.imap." + addressHash(address) }
func accountErrorKey(id int64) string        { return fmt.Sprintf("inbound.mail.error:%d", id) }
