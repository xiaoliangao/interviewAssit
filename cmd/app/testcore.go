package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"time"
)

// serveTestCore 只为浏览器验收提供一个绑定调用，沿用验收页面的问候格式。
func serveTestCore(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("测试页面需要目录")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	host := listener.Addr().String()
	origin := "http://" + host
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServer(http.Dir(dir)))
	mux.HandleFunc("POST /__cv_test/bind", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != origin {
			http.Error(w, "来源无效", http.StatusForbidden)
			return
		}
		var request struct {
			Method string   `json:"method"`
			Args   []string `json:"args"`
		}
		body := http.MaxBytesReader(w, r.Body, 4096)
		if err := json.NewDecoder(body).Decode(&request); err != nil ||
			request.Method != "Greeter.Greet" || len(request.Args) != 1 {
			http.Error(w, "绑定调用无效", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		name := request.Args[0]
		if name == "" {
			name = "stranger"
		}
		_ = json.NewEncoder(w).Encode("Hello, " + name + "! This message comes from Go.")
	})
	server := http.Server{
		ReadHeaderTimeout: 3 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != host {
				http.Error(w, "地址无效", http.StatusForbidden)
				return
			}
			mux.ServeHTTP(w, r)
		}),
	}
	fmt.Println(origin)
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
