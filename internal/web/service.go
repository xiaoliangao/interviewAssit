// Package web 提供联网搜索、读网页和岗位导入。
package web

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Redactor interface {
	Session(context.Context, redact.Scope) (*redact.Session, error)
}

type Deps struct {
	DB            *store.DB
	Layout        store.Layout
	Secrets       *secrets.File
	Caller        llmcall.Caller
	Redactor      Redactor
	Articles      jobs.ArticleReader
	Postings      jobs.PostingReader
	Store         jobs.Store
	Scorer        jobs.Scorer
	CurrentTarget func(context.Context) (int64, error)
	Now           func() time.Time
	Log           func(context.Context, string, slog.Level, string) error
	Options       Options
}

type Options struct {
	AnySearchURL  string
	DeepSeekURL   string
	TestMode      bool
	fetchTimeout  time.Duration
	searchTimeout time.Duration
}

type Service struct {
	deps        Deps
	cache       string
	fetchClient *http.Client

	mu        sync.Mutex
	hosts     map[string]*hostLimit
	fetching  map[string]chan struct{}
	nextSweep time.Time

	statusMu     sync.Mutex
	providerErrs map[string]bool
}

func New(deps Deps) (*Service, error) {
	if deps.DB == nil || deps.Secrets == nil || deps.Caller == nil {
		return nil, errors.New("联网需要数据库、密钥文件和模型调用")
	}
	if deps.Redactor == nil {
		deps.Redactor = deps.Caller
	}
	if deps.Layout.Cache == "" {
		deps.Layout = deps.DB.Layout
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Options.AnySearchURL == "" {
		deps.Options.AnySearchURL = "https://api.anysearch.com/mcp"
	}
	if deps.Options.DeepSeekURL == "" {
		deps.Options.DeepSeekURL = "https://api.deepseek.com/v1/tools/search"
	}
	if deps.Options.fetchTimeout <= 0 {
		deps.Options.fetchTimeout = 20 * time.Second
	}
	if deps.Options.searchTimeout <= 0 {
		deps.Options.searchTimeout = 10 * time.Second
	}
	dir := filepath.Join(deps.Layout.Cache, "web")
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("网页缓存须使用私有目录")
	}
	s := &Service{
		deps: deps, cache: dir, hosts: make(map[string]*hostLimit),
		fetching: make(map[string]chan struct{}), providerErrs: make(map[string]bool),
	}
	s.fetchClient = s.newFetchClient()
	return s, nil
}

type callMeta struct {
	conversationID int64
	taskID         int64
	traceID        string
	background     bool
}

type metaKey struct{}

func withMeta(ctx context.Context, info callMeta) context.Context {
	if info.traceID == "" {
		info.traceID = "web-" + rand.Text()
	}
	return context.WithValue(ctx, metaKey{}, info)
}

func meta(ctx context.Context) callMeta {
	info, _ := ctx.Value(metaKey{}).(callMeta)
	return info
}

func (m callMeta) scope() redact.Scope {
	if m.conversationID > 0 {
		return redact.Scope{Kind: redact.ScopeConversation, ID: m.conversationID}
	}
	return redact.Scope{Kind: redact.ScopeTask, ID: m.taskID}
}

func (s *Service) usage(ctx context.Context, kind, task, provider string) error {
	return s.usageWithModel(ctx, kind, task, provider, "", llm.TokenUsage{})
}

func (s *Service) usageWithModel(ctx context.Context, kind, task, provider, model string, usage llm.TokenUsage) error {
	m := meta(ctx)
	if m.traceID == "" {
		m.traceID = "web-" + rand.Text()
	}
	// 即使请求被取消，当次用量也要落库。
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := s.deps.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: kind, Task: task, Provider: provider, Model: nullableText(model),
		InputTokens:      sql.NullInt64{Int64: usage.InputTokens, Valid: usage.Reported},
		OutputTokens:     sql.NullInt64{Int64: usage.OutputTokens, Valid: usage.Reported},
		CacheReadTokens:  sql.NullInt64{Int64: usage.CacheReadTokens, Valid: usage.Reported},
		CacheWriteTokens: sql.NullInt64{Int64: usage.CacheWriteTokens, Valid: usage.Reported},
		Units:            nullableID(1), ConversationID: nullableID(m.conversationID),
		TaskID: nullableID(m.taskID), TraceID: m.traceID, CreatedAt: s.deps.Now().UnixMilli(),
	})
	if err != nil && s.deps.Log != nil {
		_ = s.deps.Log(ctx, m.traceID, slog.LevelWarn, "保存联网用量失败")
	}
	return err
}

func nullableID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id > 0}
}

func nullableText(text string) sql.NullString {
	return sql.NullString{String: text, Valid: text != ""}
}

func idPointer(id int64) *int64 {
	if id > 0 {
		return &id
	}
	return nil
}
