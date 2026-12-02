package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

const MaxFeedBytes = 5 << 20
const FeedTimeout = 20 * time.Second

type FeedRequest struct {
	URL                string
	MaxBytes           int64
	Timeout            time.Duration
	ETag, LastModified string
}

type FeedResponse struct {
	Status                  int
	URL, ETag, LastModified string
	Body                    []byte
}

var ErrFeedSize = errors.New("信息源响应超过大小上限")

// 订阅使用条件请求，连接与读网页共用地址检查和限速。
func (s *Service) FetchFeed(ctx context.Context, in FeedRequest) (FeedResponse, error) {
	if in.MaxBytes <= 0 || in.Timeout <= 0 {
		return FeedResponse{}, errors.New("信息源读取上限无效")
	}
	in.MaxBytes = min(in.MaxBytes, MaxFeedBytes)
	in.Timeout = min(in.Timeout, FeedTimeout)
	u, err := normalizeURL(in.URL)
	if err != nil {
		return FeedResponse{}, err
	}
	if err := s.checkHost(u); err != nil {
		return FeedResponse{}, err
	}
	if linkOnly(u.Hostname()) || isNowcoder(u.Hostname()) {
		return FeedResponse{}, errors.New("此网站不支持订阅读取")
	}
	ctx, cancel := context.WithTimeout(ctx, in.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return FeedResponse{}, ErrAddress
	}
	req.Header.Set("User-Agent", "CampusFeeds/1.0")
	if in.ETag != "" {
		req.Header.Set("If-None-Match", in.ETag)
	}
	if in.LastModified != "" {
		req.Header.Set("If-Modified-Since", in.LastModified)
	}
	res, err := s.fetchClient.Do(req)
	if err != nil {
		switch {
		case errors.Is(err, ErrFakeIPPlain):
			return FeedResponse{}, ErrFakeIPPlain
		case errors.Is(err, ErrAddress):
			return FeedResponse{}, ErrAddress
		case ctx.Err() != nil:
			return FeedResponse{}, ctx.Err()
		default:
			return FeedResponse{}, errors.New("信息源请求失败")
		}
	}
	defer res.Body.Close()
	out := FeedResponse{Status: res.StatusCode, URL: res.Request.URL.String(), ETag: res.Header.Get("ETag"), LastModified: res.Header.Get("Last-Modified")}
	if res.StatusCode == http.StatusNotModified {
		return out, nil
	}
	if res.StatusCode != http.StatusOK {
		return out, fmt.Errorf("信息源返回 HTTP %d", res.StatusCode)
	}
	if res.ContentLength > in.MaxBytes {
		return out, ErrFeedSize
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, in.MaxBytes+1))
	if err != nil {
		return out, errors.New("信息源响应未读取完整")
	}
	if int64(len(body)) > in.MaxBytes {
		return out, ErrFeedSize
	}
	out.Body = body
	return out, nil
}
