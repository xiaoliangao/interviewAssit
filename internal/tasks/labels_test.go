package tasks

import "testing"

func TestLabels(t *testing.T) {
	if got := RuleLabel("daily 08:00") + " · " + KindLabel("jobs.collect"); got != "每天 08:00 · 采集岗位" {
		t.Fatalf("got %q", got)
	}
	if got := KindLabel("mail.sync.v2"); got != "后台任务" {
		t.Fatalf("unknown kind leaked: %q", got)
	}
}
