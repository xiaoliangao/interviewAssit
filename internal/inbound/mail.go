package inbound

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/emersion/go-imap/v2"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type mailParams struct {
	Periodic  bool   `json:"periodic,omitempty"`
	AccountID int64  `json:"account_id,omitempty"`
	Address   string `json:"address,omitempty"`
	CreatedAt int64  `json:"created_at,omitempty"`
}

type mailCursor struct {
	UIDValidity uint32   `json:"uidvalidity"`
	LastUID     imap.UID `json:"last_uid"`
	CheckedAt   int64    `json:"checked_at"`
	Since       int64    `json:"since,omitempty"`
	Initial     bool     `json:"initial,omitempty"`
}

func (s *Service) runMail(ctx context.Context, task tasks.Task) error {
	var input mailParams
	if json.Unmarshal([]byte(task.Params), &input) != nil || (!input.Periodic && input.AccountID <= 0) {
		return errors.New("收取邮件的任务参数无效")
	}
	accounts, err := s.ListAccounts(ctx)
	if err != nil || len(accounts) == 0 {
		return err
	}
	if s.deps.Dial == nil {
		return errUnavailable
	}
	retryErr := s.retrySignals(ctx, "email")
	if retryErr != nil && !errors.Is(retryErr, errSignal) {
		return retryErr
	}
	for _, account := range accounts {
		if !input.Periodic && account.ID != input.AccountID {
			continue
		}
		if err := s.wait(ctx, "imap"); err != nil {
			return err
		}
		row, err := s.loadAccount(ctx, account.ID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if !input.Periodic && (row.Address != input.Address || row.CreatedAt != input.CreatedAt) {
			continue
		}
		ids, syncErr := s.collectMail(ctx, row)
		if errors.Is(syncErr, errAccountChanged) {
			syncErr = nil
		}
		if ctx.Err() != nil || errors.Is(syncErr, browser.ErrPaused) || errors.Is(syncErr, browser.ErrOffline) {
			return errors.Join(ctx.Err(), syncErr)
		}
		if syncErr != nil {
			if err := s.setAccountError(ctx, row, syncErr); err != nil && !errors.Is(err, errAccountChanged) {
				return err
			}
		}
		if err := s.ingest(ctx, ids); err != nil && !errors.Is(err, errSignal) {
			return err
		}
		if !input.Periodic {
			return syncErr
		}
	}
	return nil
}

func (s *Service) loadAccount(ctx context.Context, id int64) (sqlitegen.MailAccount, error) {
	var row sqlitegen.MailAccount
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).InboundAccount(ctx, id)
		return err
	})
	return row, err
}

func stillCurrent(ctx context.Context, q *sqlitegen.Queries, account sqlitegen.MailAccount) error {
	row, err := q.InboundAccount(ctx, account.ID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (row.CreatedAt != account.CreatedAt || row.Address != account.Address)) {
		return errAccountChanged
	}
	return err
}

func (s *Service) setAccountError(ctx context.Context, account sqlitegen.MailAccount, cause error) error {
	msg := "本机保存邮件失败，请稍后重试"
	for _, known := range []error{errConnect, errAuth, errIMAPDisabled, errInbox, errNetEaseID, errReadMail, errReadSecret, errUnavailable} {
		if errors.Is(cause, known) {
			msg = known.Error()
			break
		}
	}
	value, _ := json.Marshal(msg)
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		if err := stillCurrent(ctx, q, account); err != nil {
			return nil, err
		}
		_, err := q.PutSetting(ctx, sqlitegen.PutSettingParams{
			Key: accountErrorKey(account.ID), Value: string(value), UpdatedAt: s.deps.Now().UnixMilli(),
		})
		return []store.Change{{Table: "mail_accounts", ID: account.ID}}, err
	})
}

func (s *Service) collectMail(ctx context.Context, account sqlitegen.MailAccount) ([]int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	start := s.deps.Now()
	cursors := make(map[string]mailCursor)
	if err := json.Unmarshal([]byte(account.Cursors), &cursors); err != nil || cursors == nil {
		return nil, errors.New("本机邮件收取进度无效")
	}
	code, err := s.authCode(account.Address)
	if err != nil {
		return nil, err
	}
	conn, selected, err := s.openInbox(ctx, account.Address, account.ImapHost, code)
	if err != nil {
		return nil, err
	}
	defer conn.close()
	sent := sentLookup{open: func() (*mailConnection, error) {
		return s.connectMail(ctx, account.Address, account.ImapHost, code)
	}}
	defer sent.close()

	cursor := cursors[inbox]
	if cursor.UIDValidity == 0 {
		cursor = mailCursor{UIDValidity: selected.UIDValidity, Since: start.AddDate(0, 0, -30).UnixMilli(), Initial: true}
	} else if cursor.UIDValidity != selected.UIDValidity {
		checked := cursor.CheckedAt
		if checked == 0 && account.SyncedAt.Valid {
			checked = account.SyncedAt.Int64
		}
		if checked == 0 {
			checked = start.AddDate(0, 0, -30).UnixMilli()
		}
		cursor = mailCursor{UIDValidity: selected.UIDValidity, Since: checked}
	}

	criteria := &imap.SearchCriteria{}
	var since time.Time
	if cursor.Since != 0 {
		since = time.UnixMilli(cursor.Since).In(start.Location())
		criteria.Since = since
		if cursor.Initial {
			// 服务器按邮件自己的时区比较日期，精确时限在本机判断。
			criteria.Since = since.AddDate(0, 0, -1)
		}
	}
	if cursor.LastUID > 0 && cursor.LastUID < ^imap.UID(0) {
		var set imap.UIDSet
		set.AddRange(cursor.LastUID+1, 0)
		criteria.UID = []imap.UIDSet{set}
	}

	var uids []imap.UID
	switch {
	case selected.NumMessages == 0, cursor.LastUID == ^imap.UID(0):
	case selected.UIDNext > 0 && selected.UIDNext-1 <= cursor.LastUID:
	default:
		found, err := conn.client.UIDSearch(criteria, nil).Wait()
		if err != nil {
			return nil, errReadMail
		}
		// IMAP 的 n:* 会反向匹配当前最大 UID，仍需在本机核对下限。
		uids = slices.DeleteFunc(found.AllUIDs(), func(uid imap.UID) bool {
			return uid <= cursor.LastUID || (selected.UIDNext > 0 && uid >= selected.UIDNext)
		})
		slices.Sort(uids)
	}

	var urls []string
	if len(uids) > 0 {
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			urls, err = sqlitegen.New(tx).InboundCompanyURLs(ctx)
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	companies := companyDomains(urls)
	var saved []int64
	for batch := range slices.Chunk(uids, 8) {
		if err := s.wait(ctx, ""); err != nil {
			return saved, err
		}
		section := &imap.FetchItemBodySection{Peek: true, Partial: &imap.SectionPartial{Size: 4 << 20}}
		items, err := conn.client.Fetch(imap.UIDSetNum(batch...), &imap.FetchOptions{
			UID: true, InternalDate: true, BodySection: []*imap.FetchItemBodySection{section},
		}).Collect()
		if err != nil {
			return saved, errReadMail
		}
		var batchMessages []sqlitegen.InboundInsertMessageParams
		for _, item := range items {
			raw := item.FindBodySection(section)
			if raw == nil {
				return saved, errReadMail
			}
			if cursor.Initial && !item.InternalDate.IsZero() && item.InternalDate.Before(since) {
				continue
			}
			decoded, ok := decodeMail(raw)
			if !ok || senderDomain(decoded.from) == "" || decoded.from == account.Address {
				continue
			}
			if !relevantMail(decoded, companies) {
				matched, err := sent.containsAny(decoded.references)
				if err != nil {
					return saved, err
				}
				if !matched {
					continue
				}
			}
			batchMessages = append(batchMessages, mailRecord(account, decoded, raw, item.InternalDate, start))
		}
		if err := s.wait(ctx, ""); err != nil {
			return saved, err
		}
		cursor.LastUID = batch[len(batch)-1]
		cursors[inbox] = cursor
		ids, err := s.saveMailBatch(ctx, account, batchMessages, cursors, false)
		if err != nil {
			return saved, err
		}
		saved = append(saved, ids...)
	}
	if err := s.wait(ctx, ""); err != nil {
		return saved, err
	}
	if selected.UIDNext > 0 {
		cursor.LastUID = max(cursor.LastUID, selected.UIDNext-1)
	}
	cursor.CheckedAt = start.UnixMilli()
	cursor.Since, cursor.Initial = 0, false
	cursors[inbox] = cursor
	_, err = s.saveMailBatch(ctx, account, nil, cursors, true)
	return saved, err
}

func mailRecord(account sqlitegen.MailAccount, m decodedMail, raw []byte, date, now time.Time) sqlitegen.InboundInsertMessageParams {
	digest := sha256.Sum256(raw)
	if m.messageID != "" {
		digest = sha256.Sum256([]byte(m.messageID))
	}
	prefix := "email:" + addressHash(account.Address)
	// Message-ID 跨 UIDVALIDITY 重置保持不变，缺失时用原文摘要。
	key := fmt.Sprintf("%s:%s:%x", prefix, inbox, digest)
	thread := key
	if len(m.references) > 0 {
		thread = fmt.Sprintf("%s:%s:%x", prefix, inbox, sha256.Sum256([]byte(m.references[0])))
	}
	if date.IsZero() {
		date = now
	}
	flags, _ := json.Marshal(mailFlags(m))
	return sqlitegen.InboundInsertMessageParams{
		Channel: "email", ThreadKey: thread, Direction: "in", Body: m.body,
		Sender: stringOrNull(m.from), Subject: stringOrNull(m.subject), Flags: string(flags),
		ReceivedAt: date.UnixMilli(), CreatedAt: now.UnixMilli(), SourceKey: stringOrNull(key),
		AccountID: sql.NullInt64{Int64: account.ID, Valid: true},
	}
}

func (s *Service) saveMailBatch(ctx context.Context, account sqlitegen.MailAccount, messages []sqlitegen.InboundInsertMessageParams, cursors map[string]mailCursor, complete bool) ([]int64, error) {
	rawCursors, _ := json.Marshal(cursors)
	var ids []int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		if err := stillCurrent(ctx, q, account); err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, message := range messages {
			id, err := q.InboundInsertMessage(ctx, message)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
			ids = append(ids, id)
			changes = append(changes, store.Change{Table: "messages", ID: id})
		}
		now := s.deps.Now().UnixMilli()
		synced := account.SyncedAt
		if complete {
			synced = sql.NullInt64{Int64: now, Valid: true}
			if err := q.InboundDeleteSetting(ctx, accountErrorKey(account.ID)); err != nil {
				return nil, err
			}
		}
		n, err := q.InboundAdvanceAccount(ctx, sqlitegen.InboundAdvanceAccountParams{
			ID: account.ID, Address: account.Address, CreatedAt: account.CreatedAt,
			Cursors: string(rawCursors), SyncedAt: synced, UpdatedAt: now,
		})
		if err == nil && n == 0 {
			return nil, errAccountChanged
		}
		return append(changes, store.Change{Table: "mail_accounts", ID: account.ID}), err
	})
	if err != nil {
		return nil, err
	}
	return ids, nil
}
