package interview

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/web"
)

type PoolQuestion struct {
	Text       string   `json:"text"`
	Technology string   `json:"technology,omitempty"`
	Sources    []string `json:"sources"`
	LibraryID  int64    `json:"library_id,omitempty"`
}

type researchPage struct {
	Index int    `json:"index"`
	Title string `json:"title"`
	Text  string `json:"text"`
	URL   string `json:"-"`
	Tech  string `json:"-"`
}

// 查询只复用表内原词，绝不把原文里的匹配片段拼回去。
var technologyNames = strings.Fields(`
	Go Golang Java Kotlin Scala Python Rust Swift JavaScript TypeScript Node.js C++ C#
	Spring SpringBoot Django Flask FastAPI Gin React Vue Angular Next.js
	Redis Kafka RabbitMQ RocketMQ Pulsar MySQL PostgreSQL SQLite SQL MongoDB Elasticsearch
	OpenSearch ClickHouse Hadoop Spark Flink Docker Kubernetes K8s Istio Envoy Nginx
	gRPC GraphQL REST WebSocket Protobuf Linux Git Terraform Prometheus Grafana OpenTelemetry
	PyTorch TensorFlow NumPy Pandas CUDA OAuth OAuth2 JWT TLS HTTP TCP UDP QUIC DNS
	RAG LangChain LangGraph Milvus FAISS 容器编排 服务网格 向量数据库
`)
var asciiWord = regexp.MustCompile(`[\p{Latin}\p{Nd}]+(?:[._-][\p{Latin}\p{Nd}]+)*(?:\+\+|#)?`)
var publicCompany = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} .&()（）·-]{0,63}$`)

func techniques(text string, private []string) []string {
	var out []string
	seen := make(map[string]bool)
	for _, term := range asciiWord.FindAllString(text, -1) {
		for _, fixed := range technologyNames {
			if strings.EqualFold(term, fixed) && !seen[fixed] && !containsPrivate(fixed, private) {
				seen[fixed] = true
				out = append(out, fixed)
				break
			}
		}
	}
	for _, fixed := range []string{"容器编排", "服务网格", "向量数据库"} {
		if strings.Contains(text, fixed) && !containsPrivate(fixed, private) {
			out = append(out, fixed)
		}
	}
	return out
}

func containsPrivate(value string, private []string) bool {
	value = normalizedText(value)
	return slices.ContainsFunc(private, func(p string) bool {
		return p != "" && strings.Contains(value, normalizedText(p))
	})
}

func (s *Service) privateWords(ctx context.Context) ([]string, error) {
	experiences, err := s.deps.Profile.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	var words []string
	for _, exp := range experiences {
		switch exp.Kind {
		case "project":
			words = append(words, exp.Title, exp.Org)
		case "education":
			words = append(words, exp.Org, exp.Title)
		}
	}
	if registry, ok := s.deps.Profile.(interface {
		InterviewPrivateValues(context.Context) ([]string, error)
	}); ok {
		values, err := registry.InterviewPrivateValues(ctx)
		if err != nil {
			return nil, err
		}
		words = append(words, values...)
	}
	return words, nil
}

func sourceURL(text string) bool {
	u, err := url.Parse(text)
	return err == nil && u.Hostname() != "" && u.User == nil && (u.Scheme == "https" || u.Scheme == "http")
}

func (s *Service) research(ctx context.Context, id int64, trace, company string, tech, private []string) []PoolQuestion {
	if s.deps.Search == nil {
		return nil
	}
	company = strings.TrimSpace(company)
	if !publicCompany.MatchString(company) || containsPrivate(company, private) {
		company = ""
	}
	type query struct{ text, tech string }
	var queries []query
	if company != "" {
		queries = append(queries, query{text: company})
	}
	for _, name := range tech[:min(4, len(tech))] {
		queries = append(queries, query{text: name, tech: name})
	}
	var pages []researchPage
	seen := make(map[string]bool)
	for _, q := range queries {
		results, err := s.deps.Search.Search(ctx, q.text, web.SearchOptions{Limit: 3, TraceID: trace})
		if err != nil {
			s.logWarning(ctx, id, "检索模拟面试材料失败")
			continue
		}
		items := slices.Clone(results.Items)
		slices.SortStableFunc(items, func(a, b web.SearchItem) int { return sourcePriority(b.URL) - sourcePriority(a.URL) })
		for _, item := range items {
			if !sourceURL(item.URL) || seen[item.URL] {
				continue
			}
			seen[item.URL] = true
			page := researchPage{Index: len(pages) + 1, Title: item.Title, Text: item.Snippet, URL: item.URL, Tech: q.tech}
			if body, err := s.deps.Search.Fetch(ctx, item.URL); err == nil {
				if body.Title != "" {
					page.Title = body.Title
				}
				if body.Text != "" {
					page.Text = body.Text
				}
			}
			page.Title, page.Text = shortRunes(page.Title, 160), shortRunes(page.Text, 2500)
			if page.Title != "" || page.Text != "" {
				pages = append(pages, page)
			}
			break
		}
	}
	if len(pages) == 0 || ctx.Err() != nil {
		return nil
	}
	req, err := modelRequest(llm.TaskBrief, "question-pool-v1", poolPrompt, poolSchema,
		redact.Scope{Kind: redact.ScopeInterview, ID: id}, pages)
	if err == nil {
		req.Background, req.Call.TraceID = true, trace
		result, err := s.deps.Caller.Call(ctx, req)
		if err == nil {
			var items []struct {
				Index int    `json:"index"`
				Text  string `json:"text"`
			}
			if json.Unmarshal(result.JSON, &items) == nil {
				var questions []PoolQuestion
				for _, item := range items {
					if item.Index > 0 && item.Index <= len(pages) && strings.TrimSpace(item.Text) != "" {
						p := pages[item.Index-1]
						questions = append(questions, PoolQuestion{Text: item.Text, Technology: p.Tech, Sources: []string{p.URL}})
					}
				}
				if len(questions) != 0 {
					return questions
				}
			}
		}
	}
	var fallback []PoolQuestion
	for _, page := range pages {
		if page.Title != "" {
			fallback = append(fallback, PoolQuestion{
				Text:       fmt.Sprintf("结合《%s》讨论一个适用场景和验证方法。", page.Title),
				Technology: page.Tech, Sources: []string{page.URL},
			})
		}
	}
	return fallback
}

func sourcePriority(text string) int {
	u, err := url.Parse(text)
	if err != nil {
		return 0
	}
	host := u.Hostname()
	if strings.HasPrefix(host, "docs.") || strings.HasPrefix(host, "developer.") ||
		strings.HasPrefix(host, "kafka.apache.") || slices.Contains([]string{"go.dev", "redis.io", "kubernetes.io", "postgresql.org", "www.postgresql.org"}, host) {
		return 2
	}
	if !strings.Contains(host, "nowcoder.") {
		return 1
	}
	return 0
}

func shortRunes(text string, limit int) string {
	count := 0
	for index := range text {
		if count == limit {
			return text[:index]
		}
		count++
	}
	return text
}

func (s *Service) logWarning(ctx context.Context, id int64, message string) {
	if s.deps.Log != nil {
		_ = s.deps.Log.Log(context.WithoutCancel(ctx), taskTrace(id), slog.LevelWarn, message)
	}
}

func (s *Service) supplement(id int64, ctx context.Context, text string, private []string) {
	if s.deps.Search == nil {
		return
	}
	tech := techniques(text, private)
	if len(tech) == 0 {
		return
	}
	s.startBackground(ctx, id, 45*time.Second, func(ctx context.Context) {
		meta, ok := s.reserveTechnologies(ctx, id, tech)
		if !ok {
			return
		}
		trace := taskTrace(id) + "-search-" + rand.Text()
		got := s.research(ctx, id, trace, "", meta, private)
		save, release := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer release()
		cost := s.traceCost(save, trace)
		_ = s.updateMock(save, id, true, func(state *mockState) {
			state.ModelCost = addCost(state.ModelCost, cost)
			state.Pool = append(state.Pool, got...)
		})
	})
}
