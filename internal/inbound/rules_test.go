package inbound

import (
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
)

func TestMailRelevance(t *testing.T) {
	companies := companyDomains([]string{"https://careers.example.com/jobs", "https://example.mokahr.com/jobs"})
	for _, tt := range []struct {
		sender, subject, body string
		want                  bool
	}{
		{"name@hr.example.com", "你好", "周五下午方便吗？", true},
		{"name@notify.mokahr.com", "谢谢", "下周见", true},
		{"name@example.invalid", "有新的时间可选", "请回复确认是否参加面试。", true},
		{"name@example.invalid", "Interview availability", "Hello", true},
		{"name@mokahr.com.example.invalid", "无标题", "您好", false},
		{"name@example.invalid", "招聘周报", "校园招聘有新的推荐", false},
		{"name@example.invalid", "Special offer", "优惠券、实习日志", false},
		{"name@example.invalid", "项目复盘", "下周参加英语考试。", false},
	} {
		m := decodedMail{from: tt.sender, subject: tt.subject, body: tt.body}
		if got := relevantMail(m, companies); got != tt.want {
			t.Errorf("relevantMail(%q, %q) = %v, want %v", tt.sender, tt.subject, got, tt.want)
		}
	}
}

func TestMailMIME(t *testing.T) {
	for _, tt := range []struct {
		charset     string
		encoder     encoding.Encoding
		contentType string
		body, want  string
	}{
		{"gb18030", simplifiedchinese.GB18030, "text/plain", "面试邀请 𠮷", "面试邀请 𠮷"},
		{"big5", traditionalchinese.Big5, "text/html",
			`<script>略過</script><p>請確認 <b>面試</b></p><a href="https://example.invalid/interview">選時段</a>`,
			"請確認 面試\n選時段 (https://example.invalid/interview)"},
	} {
		t.Run(tt.charset, func(t *testing.T) {
			encoded, err := tt.encoder.NewEncoder().String(tt.body)
			if err != nil {
				t.Fatal(err)
			}
			raw := fmt.Sprintf("From: name@example.com\r\nContent-Type: %s; charset=%s\r\nContent-Transfer-Encoding: base64\r\n\r\n%s",
				tt.contentType, tt.charset, base64.StdEncoding.EncodeToString([]byte(encoded)))
			msg, ok := decodeMail([]byte(raw))
			if !ok || strings.TrimSpace(msg.body) != tt.want {
				t.Fatalf("正文 = %q, want %q", msg.body, tt.want)
			}
		})
	}
}
