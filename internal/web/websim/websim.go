// Package websim 提供两个供本机验收用的搜索服务。
package websim

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type Config struct {
	AnyStatus       int
	AnyDelay        time.Duration
	AnyToolError    bool
	AnyJSON         json.RawMessage
	AnyText         string
	AnyRequest      func(query string, limit int, authorization string)
	DeepSeekStatus  int
	DeepSeekJSON    json.RawMessage
	DeepSeekRequest func(query string, limit int, authorization string)
}

type searchArgs struct {
	Query string `json:"query"`
	Limit int    `json:"max_results"`
}

func Start(cfg Config) (anysearchURL, deepseekURL string, stop func()) {
	anyText := cfg.AnyText
	if anyText == "" {
		anyText = string(cfg.AnyJSON)
		if anyText == "" {
			anyText = `{"results":[]}`
		}
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "websim", Version: "1.0"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "search"}, func(ctx context.Context, req *mcp.CallToolRequest, args searchArgs) (*mcp.CallToolResult, any, error) {
		if cfg.AnyRequest != nil {
			cfg.AnyRequest(args.Query, args.Limit, req.Extra.Header.Get("Authorization"))
		}
		if cfg.AnyDelay > 0 {
			timer := time.NewTimer(cfg.AnyDelay)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			case <-timer.C:
			}
		}
		if cfg.AnyToolError {
			return nil, nil, errors.New("模拟 AnySearch 搜索失败")
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: anyText}}}, nil, nil
	})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server },
		&mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	anyHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cfg.AnyStatus != 0 && cfg.AnyStatus != http.StatusOK {
			w.WriteHeader(cfg.AnyStatus)
			return
		}
		handler.ServeHTTP(w, r)
	})
	deepHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		var request struct {
			Query       string `json:"query"`
			Count       int    `json:"count"`
			NeedContent bool   `json:"need_content"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Query == "" || request.Count < 1 || request.NeedContent {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if cfg.DeepSeekRequest != nil {
			cfg.DeepSeekRequest(request.Query, request.Count, r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		if cfg.DeepSeekStatus != 0 {
			w.WriteHeader(cfg.DeepSeekStatus)
		}
		body := cfg.DeepSeekJSON
		if len(body) == 0 {
			body = json.RawMessage(`{"results":[]}`)
		}
		_, _ = w.Write(body)
	})
	anyHTTP, deepHTTP := httptest.NewServer(anyHandler), httptest.NewServer(deepHandler)
	return anyHTTP.URL, deepHTTP.URL, func() {
		anyHTTP.Close()
		deepHTTP.Close()
	}
}
