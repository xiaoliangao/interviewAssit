// Package fakegh 提供演示自检用的本机 GitHub REST 夹具。
package fakegh

import (
	"archive/zip"
	"embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path"
	"strings"
	"time"
)

const CampusHash = "a3f9c1e000000000000000000000000000000001"
const CanaryEmail = "canary@example.invalid"
const FixtureToken = "ghp_NotARealTokenOnlyForFakeFixture12345"

//go:embed all:testdata/campus testdata/dependency.js.txt
var files embed.FS

type Server struct{ *httptest.Server }

func New() *Server {
	return &Server{httptest.NewServer(http.HandlerFunc(serve))}
}

type owner struct {
	Login string `json:"login"`
	Type  string `json:"type"`
}

type repository struct {
	ID            int    `json:"id"`
	Name          string `json:"name"`
	FullName      string `json:"full_name"`
	Owner         owner  `json:"owner"`
	Language      string `json:"language"`
	Stars         int    `json:"stargazers_count"`
	CreatedAt     string `json:"created_at"`
	DefaultBranch string `json:"default_branch"`
	HTMLURL       string `json:"html_url"`
	CloneURL      string `json:"clone_url"`
	Description   string `json:"description,omitempty"`
}

func repositories() []repository {
	names := []string{"username/campus-market", "username/raft-kv", "username/blog", "acme-corp/order-service"}
	languages := []string{"Go", "Go", "TypeScript", "Go"}
	stars := []int{38, 12, 0, 0}
	var result []repository
	for i, name := range names {
		o, r, _ := strings.Cut(name, "/")
		kind := "User"
		if o == "acme-corp" {
			kind = "Organization"
		}
		result = append(result, repository{
			ID: i + 1, Name: r, FullName: name, Owner: owner{o, kind}, Language: languages[i], Stars: stars[i],
			CreatedAt: "2024-03-01T00:00:00Z", DefaultBranch: "main",
			HTMLURL: "https://github.com/" + name, CloneURL: "https://github.com/" + name + ".git",
		})
	}
	return result
}

func send(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}

func nextPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Link", fmt.Sprintf("<http://%s%s?page=2>; rel=\"next\", <http://%s%s?page=2>; rel=\"last\"", r.Host, r.URL.Path, r.Host, r.URL.Path))
}

func serve(w http.ResponseWriter, r *http.Request) {
	auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	switch auth {
	case "", "invalid":
		http.Error(w, "Bad credentials", http.StatusUnauthorized)
		return
	case "expired":
		w.Header().Set("GitHub-Authentication-Token-Expiration", "2024-01-01 00:00:00 +0000")
		http.Error(w, "Bad credentials", http.StatusUnauthorized)
		return
	case "forbidden":
		http.Error(w, "Resource not accessible by personal access token", http.StatusForbidden)
		return
	}
	w.Header().Set("X-RateLimit-Limit", "5000")
	w.Header().Set("X-RateLimit-Remaining", "4999")
	w.Header().Set("X-RateLimit-Reset", "1893456000")
	all := repositories()
	switch r.URL.Path {
	case "/user":
		send(w, map[string]any{"id": 10001, "login": "username"})
		return
	case "/user/repos":
		if r.URL.Query().Get("page") == "2" {
			send(w, all[2:])
		} else {
			if auth == "limited" {
				w.Header().Set("X-RateLimit-Remaining", "0")
			}
			nextPage(w, r)
			send(w, all[:2])
		}
		return
	}
	pieces := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(pieces) < 3 || pieces[0] != "repos" {
		http.NotFound(w, r)
		return
	}
	name := pieces[1] + "/" + pieces[2]
	var found *repository
	for _, repo := range all {
		if repo.FullName == name {
			found = &repo
			break
		}
	}
	if found == nil {
		http.NotFound(w, r)
		return
	}
	if len(pieces) == 3 {
		send(w, found)
		return
	}
	fixture := corpus(found.FullName)
	switch {
	case pieces[3] == "readme":
		readme := fixture["README.md"]
		send(w, map[string]any{"path": "README.md", "name": "README.md", "encoding": "base64", "size": len(readme), "content": base64.StdEncoding.EncodeToString(readme)})
	case len(pieces) == 6 && pieces[3] == "git" && pieces[4] == "trees":
		tree := []map[string]any{}
		for rel, data := range fixture {
			tree = append(tree, map[string]any{"path": rel, "type": "blob", "mode": "100644", "size": len(data)})
		}
		send(w, map[string]any{"truncated": false, "tree": tree})
	case pieces[3] == "commits":
		commits := history()
		if r.URL.Query().Get("page") == "2" {
			send(w, commits[8:])
		} else {
			nextPage(w, r)
			send(w, commits[:8])
		}
	case pieces[3] == "zipball":
		w.Header().Set("Content-Type", "application/zip")
		out := zip.NewWriter(w)
		top := strings.ReplaceAll(name, "/", "-") + "-a3f9c1e"
		for rel, data := range fixture {
			f, err := out.Create(path.Join(top, rel))
			if err != nil {
				break
			}
			if _, err := f.Write(data); err != nil {
				break
			}
		}
		_ = out.Close()
	default:
		http.NotFound(w, r)
	}
}

func corpus(name string) map[string][]byte {
	content := make(map[string][]byte)
	if name != "username/campus-market" {
		title := path.Base(name)
		if name == "acme-corp/order-service" {
			title = "美团订单服务"
		}
		content["README.md"] = []byte("# " + title + "\n\n## 功能\n\n这是测试项目。\n")
		return content
	}
	const base = "testdata/campus"
	_ = fs.WalkDir(files, base, func(filename string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		data, err := files.ReadFile(filename)
		content[strings.TrimPrefix(filename, base+"/")] = data
		return err
	})
	content["node_modules/x/index.js"], _ = files.ReadFile("testdata/dependency.js.txt")
	content["fixtures/large.json"] = []byte(`{"items":"` + strings.Repeat("x", 1<<20) + `"}`)
	return content
}

func history() []map[string]any {
	messages := []string{
		"为商品详情接入 Redis 缓存，p99 由 120ms 降至 15ms",
		"完善商品搜索提示",
		"补充下单服务说明",
		"整理接口文档",
		"优化索引查询",
		"完善商品详情",
		"补充支付结果处理",
		"让购物车更新更稳定",
		"补充缓存测试（共同作者：Canary@Example.Invalid）",
		"修复商品分类",
		"增加列表分页",
		"实现商品搜索",
		"初始化项目",
	}
	var result []map[string]any
	for i, message := range messages {
		login, email := "username", CanaryEmail
		if i == 4 {
			login, email = "friend", "name@example.com"
		}
		if i == 7 {
			login = ""
		}
		hash := fmt.Sprintf("%040x", i+1)
		if i == 0 {
			hash = CampusHash
		}
		at := time.Date(2024, time.Month(6-i/4), max(1, 20-i), 12, 0, 0, 0, time.UTC)
		var identity any
		if login != "" {
			identity = map[string]string{"login": login}
		}
		result = append(result, map[string]any{
			"sha": hash, "author": identity,
			"commit": map[string]any{"message": message, "author": map[string]any{"name": "姓名", "email": email, "date": at}},
		})
	}
	return result
}
