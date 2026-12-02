package transcribe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"cv/internal/voice"
)

const Model = "fun-asr"
const Task = "library.transcribe"

type Client struct {
	key, base string
}

func New(secretsPath string) (*Client, error) {
	config, err := voice.LoadBailian(secretsPath)
	if err != nil {
		return nil, err
	}
	return &Client{key: config.APIKey, base: "https://" + config.WorkspaceID + ".cn-beijing.maas.aliyuncs.com/api/v1"}, nil
}

var client = &http.Client{Timeout: 45 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}}

// 不把带签名的地址、服务商回显或密钥带进队列和日志。
func request(ctx context.Context, method, address string, body io.Reader, headers http.Header, size int64, dest any) error {
	req, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return errors.New("百炼请求地址无效")
	}
	req.Header = headers
	if size >= 0 {
		req.ContentLength = size
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("连接百炼失败，请检查网络后重试")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("百炼请求失败（HTTP %d）", resp.StatusCode)
	}
	if dest != nil {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 128<<20)).Decode(dest); err != nil {
			return errors.New("百炼响应不完整或格式无效")
		}
	}
	return nil
}

func (c *Client) headers() http.Header {
	h := make(http.Header)
	h.Set("Authorization", "Bearer "+c.key)
	h.Set("Content-Type", "application/json")
	return h
}

type job struct {
	Output struct {
		ID      string `json:"task_id"`
		Status  string `json:"task_status"`
		Results []struct {
			Status string `json:"subtask_status"`
			URL    string `json:"transcription_url"`
		} `json:"results"`
	} `json:"output"`
	Usage struct {
		Duration *int64 `json:"duration"`
	} `json:"usage"`
}

func (c *Client) Submit(ctx context.Context, file Upload) (string, error) {
	parameters := map[string]any{"diarization_enabled": file.Channels == 1, "language_hints": []string{"zh"}}
	if file.Channels > 1 {
		ids := make([]int, file.Channels)
		for i := range ids {
			ids[i] = i
		}
		parameters["channel_id"] = ids
	}
	raw, err := json.Marshal(map[string]any{"model": Model, "input": map[string][]string{"file_urls": {file.URL}}, "parameters": parameters})
	if err != nil {
		return "", err
	}
	h := c.headers()
	h.Set("X-DashScope-Async", "enable")
	h.Set("X-DashScope-OssResourceResolve", "enable")
	var j job
	err = request(ctx, http.MethodPost, c.base+"/services/audio/asr/transcription", bytes.NewReader(raw), h, int64(len(raw)), &j)
	if err != nil {
		return "", err
	}
	if j.Output.ID == "" || strings.ContainsAny(j.Output.ID, "/?#") {
		return "", errors.New("百炼未返回有效任务编号")
	}
	return j.Output.ID, nil
}

type Result struct {
	Text    string
	Seconds *int64
}

func ossAddress(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.User == nil && strings.HasSuffix(u.Hostname(), ".aliyuncs.com")
}

func (c *Client) Wait(ctx context.Context, id string) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 24*time.Hour)
	defer cancel()
	for {
		var j job
		err := request(ctx, http.MethodGet, c.base+"/tasks/"+url.PathEscape(id), nil, c.headers(), 0, &j)
		if err != nil {
			return Result{}, err
		}
		result := Result{Seconds: j.Usage.Duration}
		switch j.Output.Status {
		case "PENDING", "RUNNING":
			select {
			case <-ctx.Done():
				return Result{}, ctx.Err()
			case <-time.After(5 * time.Second):
			}
		case "SUCCEEDED":
			r := j.Output.Results
			if len(r) != 1 || r[0].Status != "SUCCEEDED" || !ossAddress(r[0].URL) {
				return result, errors.New("百炼未返回可用的录音转写结果")
			}
			var doc transcript
			if err := request(ctx, http.MethodGet, r[0].URL, nil, nil, 0, &doc); err != nil {
				return result, err
			}
			result.Text, err = doc.text()
			return result, err
		case "UNKNOWN":
			return result, errors.New("百炼转写结果已过期或任务不存在，请重新导入录音")
		default:
			return result, errors.New("百炼未能识别录音，请检查音频格式和时长")
		}
	}
}
