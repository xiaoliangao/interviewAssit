package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestFetchFeedLimitsAndRedirect(t *testing.T) {
	s := setupWeb(t, func(d *Deps, _ *fakeCaller) { d.Options.TestMode = true })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/declared":
			w.Header().Set("Content-Length", fmt.Sprint(40<<20+1))
			w.WriteHeader(http.StatusOK)
		case "/stream":
			w.(http.Flusher).Flush()
			fmt.Fprint(w, "12345")
		case "/redirect":
			http.Redirect(w, r, "http://192.168.1.1/private", http.StatusFound)
		}
	}))
	defer server.Close()
	for _, tc := range []struct {
		path    string
		max     int64
		timeout time.Duration
		want    error
	}{
		{"/declared", 40 << 20, 4 * time.Second, ErrFeedSize},
		{"/stream", 4, 4 * time.Second, ErrFeedSize},
		{"/redirect", 100, 4 * time.Second, ErrAddress},
	} {
		res, err := s.FetchFeed(t.Context(), FeedRequest{URL: server.URL + tc.path, MaxBytes: tc.max, Timeout: tc.timeout})
		if !errors.Is(err, tc.want) || len(res.Body) != 0 {
			t.Errorf("%s：%v，读到 %d 字节", tc.path, err, len(res.Body))
		}
	}
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer slow.Close()
	// 避免同域限速先于慢响应超时。
	_, err := s.FetchFeed(t.Context(), FeedRequest{URL: strings.Replace(slow.URL, "127.0.0.1", "localhost", 1), MaxBytes: 100, Timeout: 100 * time.Millisecond})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("超时未中止读取", err)
	}
}
