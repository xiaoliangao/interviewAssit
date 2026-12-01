package agent

import (
	"database/sql"
	"strings"
	"testing"

	"cv/internal/agent/agentapi"
	"cv/internal/store"
)

// 「最近的求职邮件」（12-01）：只给识别过的收件的标题、公司、类别和摘要；不给正文和发件人，分拣判为无关的不列。
func TestMailRecentTool(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	insert := func(body, parsed string) {
		if err := f.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			_, err := tx.ExecContext(ctx, `
				INSERT INTO messages (channel, direction, thread_key, body, parsed, sender, subject, signal_at, received_at, created_at)
				VALUES ('email', 'in', ?, ?, ?, 'name@example.com', '面试邀请', 1, 1, 1)`, body, body, parsed)
			return nil, err
		}); err != nil {
			t.Fatal(err)
		}
	}
	insert("正文甲", `{"signal":{"kind":"interview","company":"示例公司","summary":"示例公司邀请你参加二面。"}}`)
	insert("正文乙", `{"signal":{"kind":"other","triage":"jev"}}`)
	out, err := f.a.readTool(ctx, agentapi.MailRecent, []byte(`{"limit":5}`))
	if err != nil {
		t.Fatal(err)
	}
	text := out.Text
	if !strings.Contains(text, "邀请你参加二面") || strings.Contains(text, "正文") || strings.Contains(text, "example.com") ||
		strings.Count(text, `"subject"`) != 1 {
		t.Fatalf("邮件摘要工具输出 %s", text)
	}
}
