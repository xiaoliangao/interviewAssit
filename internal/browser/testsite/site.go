// Package testsite 提供仅在本机运行的招聘页面夹具。
package testsite

import (
	"embed"
	"html/template"
	"io/fs"
	"net/http"
	"net/http/httptest"
)

//go:embed site/*
var files embed.FS

var framePage = template.Must(template.ParseFS(files, "site/frame.html"))

type Site struct {
	URL      string
	FrameURL string
	main     *httptest.Server
	frame    *httptest.Server
}

func New() *Site {
	assets, err := fs.Sub(files, "site")
	if err != nil {
		panic(err)
	}
	serve := http.FileServerFS(assets)
	child := httptest.NewServer(serve)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /frame", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_ = framePage.Execute(w, child.URL+"/child.html")
	})
	mux.Handle("GET /job_detail/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fixture := r.Clone(r.Context())
		fixture.URL.Path = "/collect" + r.URL.Path
		serve.ServeHTTP(w, fixture)
	}))
	mux.HandleFunc("POST /J-success", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/success.html", http.StatusSeeOther)
	})
	mux.Handle("GET /", serve)
	main := httptest.NewServer(mux)
	return &Site{URL: main.URL, FrameURL: child.URL, main: main, frame: child}
}

func (s *Site) Close() {
	s.main.Close()
	s.frame.Close()
}
