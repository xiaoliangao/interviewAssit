package inbound

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"

	"cv/internal/followup"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	testAddress = "name@example.com"
	testCode    = "local-only-test-code"
	gbkBody     = "=C3=E6=CA=D4=D1=FB=C7=EB"
)

type testLiteral struct{ *strings.Reader }

func (r testLiteral) Size() int64 { return int64(r.Len()) }

func appendMail(t *testing.T, user *imapmemserver.User, folder string, date time.Time, raw string) *imap.AppendData {
	t.Helper()
	msg, err := user.Append(folder, testLiteral{strings.NewReader(raw)}, &imap.AppendOptions{Time: date})
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

type fakeSignals struct {
	db    *store.DB
	fail  bool
	calls []int64
}

var _ followup.Signals = (*fakeSignals)(nil)

func (s *fakeSignals) Ingest(ctx context.Context, id int64) error {
	s.calls = append(s.calls, id)
	if s.fail {
		s.fail = false
		return errors.New("夹具识别错误")
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE messages SET signal_at = 1 WHERE id = ?", id)
		return nil, err
	})
}

func (*fakeSignals) FromText(context.Context, string, int64) (int64, error) { return 0, nil }

func TestIMAPIncrementalAndReset(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	user := imapmemserver.NewUser(testAddress, testCode)
	if err := user.Create(inbox, nil); err != nil {
		t.Fatal(err)
	}
	if err := user.Create("Sent", &imap.CreateOptions{SpecialUse: []imap.MailboxAttr{imap.MailboxAttrSent}}); err != nil {
		t.Fatal(err)
	}
	mem := imapmemserver.New()
	mem.AddUser(user)
	server := imapserver.New(&imapserver.Options{
		InsecureAuth: true,
		Caps:         imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapSpecialUse: {}},
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		},
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	go func() { _ = server.Serve(ln) }()

	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	secretFile, err := secrets.Open(db.Layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	queue := tasks.New(db, tasks.Options{Now: func() time.Time { return now }, Probe: func(context.Context) bool { return true }})
	queue.SetPlatformInterval("imap", 0)
	signals := &fakeSignals{db: db, fail: true}
	var logs bytes.Buffer
	s := New(Deps{
		DB: db, Secrets: secretFile, Queue: queue, Signals: signals, TestMode: true,
		Now: func() time.Time { return now }, Log: slog.New(slog.NewTextHandler(&logs, nil)),
		Dial: func(ctx context.Context, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", ln.Addr().String())
		},
	})

	in := AccountInput{Provider: "custom", Address: testAddress, Host: "imap.example.invalid", AuthCode: testCode + "-wrong"}
	if _, err := s.AddAccount(ctx, in); !errors.Is(err, errAuth) || strings.Contains(err.Error(), in.AuthCode) {
		t.Fatalf("invalid login: %v", err)
	}
	if rows, err := s.ListAccounts(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("failed login added an account: %v, %v", rows, err)
	}
	in.AuthCode = testCode
	account, err := s.AddAccount(ctx, in)
	if err != nil {
		t.Fatal(err)
	}

	plain := func(id, from, subject, extra, body string) string {
		return fmt.Sprintf("From: %s\r\nTo: %s\r\nMessage-ID: <%s>\r\nSubject: %s\r\n%sContent-Type: text/plain; charset=utf-8\r\n\r\n%s\r\n",
			from, testAddress, id, subject, extra, body)
	}
	first := "From: no-reply@notify.mokahr.com\r\nMessage-ID: <first@example.invalid>\r\n" +
		"Subject: =?GBK?B?w+bK1NH7x+s=?=\r\nAuto-Submitted: auto-replied\r\n" +
		"Content-Type: text/plain; charset=gbk\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n" + gbkBody
	today := now.Add(-time.Hour)
	initial := appendMail(t, user, inbox, today, first)
	appendMail(t, user, inbox, today, plain("noise@example.invalid", "hr@mokahr.com.example.invalid", "招聘周报", "", "校园招聘合集"))
	appendMail(t, user, inbox, now.AddDate(0, 0, -31), plain("old@example.invalid", "hr@example.invalid", "面试邀请", "", "不会存储"))
	appendMail(t, user, "Sent", today, plain("manual@example.invalid", testAddress, "您好", "", "期待交流"))

	run := func() {
		t.Helper()
		id, err := s.CollectNow(ctx, account.ID)
		if err != nil {
			t.Fatal(err)
		}
		if ran, err := queue.RunOne(ctx); err != nil || !ran {
			t.Fatalf("收取任务：%v %v", ran, err)
		}
		task, err := db.TaskByID(ctx, id)
		if err != nil || task.State != "done" {
			t.Fatalf("收取任务结果：state=%s error=%v read=%v", task.State, task.LastError, err)
		}
	}

	run()
	rows := readTestMessages(t, db)
	if len(rows) != 1 || rows[0].body != "面试邀请" || rows[0].subject != "面试邀请" || rows[0].signaled.Valid ||
		!slices.Equal(rows[0].flags, []string{followup.FlagNoReply, followup.FlagATS, followup.FlagAutoReply}) {
		t.Fatalf("首次收取：%+v", rows)
	}
	second := plain("reply@example.invalid", "hr@example.invalid", "Re: 您好", "In-Reply-To: <manual@example.invalid>\r\n", "可以，周三下午。")
	appendMail(t, user, inbox, today, second)
	run()
	rows = readTestMessages(t, db)
	if len(rows) != 2 || rows[1].body != "可以，周三下午。" || !rows[0].signaled.Valid || !rows[1].signaled.Valid || len(signals.calls) != 3 {
		t.Fatalf("增量收取和识别补跑：%+v, calls=%v", rows, signals.calls)
	}
	if err := user.Delete(inbox); err != nil {
		t.Fatal(err)
	}
	if err := user.Create(inbox, nil); err != nil {
		t.Fatal(err)
	}
	appendMail(t, user, inbox, today, second)
	appendMail(t, user, inbox, today, first)
	reset := appendMail(t, user, inbox, now, plain("new@example.invalid", "hr@example.invalid", "Job offer", "", "Offer letter"))
	appendMail(t, user, inbox, now.AddDate(0, 0, -1), plain("earlier@example.invalid", "hr@example.invalid", "面试通知", "", "游标重建前一天"))
	if reset.UIDValidity == initial.UIDValidity {
		t.Fatal("夹具没有重置 UIDVALIDITY")
	}
	run()
	run()
	rows = readTestMessages(t, db)
	if len(rows) != 3 || rows[2].subject != "Job offer" || len(signals.calls) != 4 {
		t.Fatalf("游标重建后应只新增一条：%+v, calls=%v", rows, signals.calls)
	}
	accountRow, err := s.loadAccount(ctx, account.ID)
	var cursor map[string]mailCursor
	if err != nil || json.Unmarshal([]byte(accountRow.Cursors), &cursor) != nil ||
		cursor[inbox].UIDValidity != reset.UIDValidity || cursor[inbox].LastUID != 4 {
		t.Fatalf("游标未提交：%v，%v", accountRow.Cursors, err)
	}

	mem.AddUser(imapmemserver.NewUser(testAddress, "revoked-test-code"))
	if _, err := s.CollectNow(ctx, account.ID); err != nil {
		t.Fatal(err)
	}
	if ran, err := queue.RunOne(ctx); err != nil || !ran {
		t.Fatalf("授权码失效后的任务：%v %v", ran, err)
	}
	accounts, err := s.ListAccounts(ctx)
	if err != nil || len(accounts) != 1 || accounts[0].SyncedAt == nil || accounts[0].LastError != errAuth.Error() {
		t.Fatalf("授权码失效应显示最近的错误：%v %v", accounts, err)
	}
	mem.AddUser(user)
	run()
	accounts, err = s.ListAccounts(ctx)
	if err != nil || len(accounts) != 1 || accounts[0].LastError != "" {
		t.Fatalf("恢复后应清除最近的错误：%v %v", accounts, err)
	}

	for _, filename := range []string{db.Layout.Database, db.Layout.Database + "-wal"} {
		raw, err := os.ReadFile(filename)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte(testCode)) {
			t.Fatal("数据库包含授权码")
		}
	}
	if strings.Contains(logs.String(), testCode) {
		t.Fatal("日志包含授权码")
	}
	info, err := os.Stat(filepath.Join(db.Layout.Root, "secrets.json"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("授权码文件权限：%v %v", info, err)
	}
	if err := s.DeleteAccount(ctx, account.ID); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(db.Layout.Secrets)
	if err != nil || bytes.Contains(raw, []byte(testCode)) || len(readTestMessages(t, db)) != 3 {
		t.Fatalf("删除账号时清除授权码并保留收信记录：%v", err)
	}
	if err := db.ReadTx(ctx, func(tx *sql.Tx) error {
		count, err := sqlitegen.New(tx).InboundOutwardEmailCount(ctx)
		if err == nil && count != 0 {
			return errors.New("收取操作产生了外发邮件记录")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

type testMessage struct {
	subject, body, direction string
	id                       int64
	flags                    []string
	signaled, application    sql.NullInt64
}

func readTestMessages(t *testing.T, db *store.DB) []testMessage {
	t.Helper()
	var out []testMessage
	err := db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), "SELECT id, coalesce(subject, ''), body, direction, flags, signal_at, application_id FROM messages ORDER BY id")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row testMessage
			var flags string
			if err := rows.Scan(&row.id, &row.subject, &row.body, &row.direction, &flags, &row.signaled, &row.application); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(flags), &row.flags); err != nil {
				return err
			}
			out = append(out, row)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}
