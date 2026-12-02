package boss

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"cv/internal/browser"
)

type siteOutline struct {
	Path    string          `json:"path"`
	Buttons []string        `json:"buttons"`
	Outline json.RawMessage `json:"outline"`
}

// 地址只留路由形状，站点可把账号、会话标识放进路径或查询串。
func outlinePath(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	switch {
	case u.Path == "/web/geek/chat" || strings.HasPrefix(u.Path, "/web/geek/chat/"):
		return "/web/geek/chat"
	case strings.HasPrefix(u.Path, "/job_detail/"):
		return "/job_detail/…"
	case strings.HasPrefix(u.Path, "/collect/B-"):
		return "/collect/B-…"
	default:
		return "/…"
	}
}

func SiteOutline(ctx context.Context, p browser.Page) (siteOutline, error) {
	var out siteOutline
	err := evaluate(ctx, p, "site-outline", nil, &out)
	out.Path = outlinePath(p.URL())
	return out, err
}

func LogGreetingOutline(ctx context.Context, log *slog.Logger, p browser.Page, step string) {
	// 等待可能已超时，给只读采样单独的短期限。
	probe, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	out, err := SiteOutline(probe, p)
	log.WarnContext(probe, "BOSS 沟通窗口未识别", "step", step, "path", out.Path, "buttons", out.Buttons, "outline", string(out.Outline), "sample_ok", err == nil)
}
