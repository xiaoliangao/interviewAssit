// Package fakert 用本机连接验证快嘴的调度与出站指令。
package fakert

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type Server struct {
	URL string

	http        *httptest.Server
	logPath     string
	mu          sync.Mutex
	connections map[*websocket.Conn]bool
	nextSession int
}

func New(logPath string) *Server {
	s := &Server{logPath: logPath, connections: make(map[*websocket.Conn]bool)}
	s.http = httptest.NewServer(http.HandlerFunc(s.serve))
	s.URL = "ws" + strings.TrimPrefix(s.http.URL, "http")
	return s
}

func (s *Server) Close() {
	s.DropConnections()
	s.http.Close()
}

// DropConnections 保留监听地址，供自检验证新会话能否接上。
func (s *Server) DropConnections() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for conn := range s.connections {
		_ = conn.CloseNow()
	}
}

type command struct {
	Type    string `json:"type"`
	ID      string `json:"event_id"`
	Audio   string `json:"audio"`
	Session struct {
		Instructions string `json:"instructions"`
	} `json:"session"`
}

type event = map[string]any

func (s *Server) serve(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "" {
		http.Error(w, "禁止向假服务发送百炼密钥", http.StatusBadRequest)
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.connections[conn] = true
	s.nextSession++
	id := s.nextSession
	s.mu.Unlock()
	defer func() {
		_ = conn.CloseNow()
		s.mu.Lock()
		delete(s.connections, conn)
		s.mu.Unlock()
	}()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	conn.SetReadLimit(2 << 20)
	c := &conversation{conn: conn, ctx: ctx, cancel: cancel, session: strconv.Itoa(id)}
	c.send(event{"type": "session.created"})
	commands := make(chan command, 16)
	go func() {
		defer close(commands)
		for {
			var cmd command
			if wsjson.Read(ctx, conn, &cmd) != nil {
				return
			}
			select {
			case commands <- cmd:
			case <-ctx.Done():
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case cmd, ok := <-commands:
			if !ok {
				return
			}
			if cmd.Type == "session.update" {
				c.instructions = cmd.Session.Instructions
				if !s.log(c.instructions) {
					c.reject(cmd.ID)
					continue
				}
			}
			c.command(cmd)
		case <-c.done:
			c.finish("completed")
		}
	}
}

func (s *Server) log(instructions string) bool {
	if s.logPath == "" {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := os.OpenFile(s.logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return false
	}
	err = json.NewEncoder(f).Encode(event{"type": "session.update", "instructions": instructions})
	return f.Close() == nil && err == nil
}

type conversation struct {
	conn   *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc

	instructions         string
	session              string
	item, response, text string
	seq, buffered, total int
	done                 <-chan time.Time
}

func (c *conversation) send(e event) {
	if wsjson.Write(c.ctx, c.conn, e) != nil {
		c.cancel()
	}
}

func (c *conversation) reject(id string) {
	c.send(event{"type": "error", "error": event{"event_id": id, "code": "invalid_request"}})
}

func (c *conversation) id(prefix string) string {
	c.seq++
	return prefix + c.session + "-" + strconv.Itoa(c.seq)
}

func (c *conversation) command(cmd command) {
	switch cmd.Type {
	case "session.update":
		c.send(event{"type": "session.updated"})
	case "input_audio_buffer.append":
		pcm, err := base64.StdEncoding.DecodeString(cmd.Audio)
		if err != nil || len(pcm) == 0 {
			c.reject(cmd.ID)
			return
		}
		if c.item == "" {
			c.item = c.id("answer-")
			c.send(event{"type": "input_audio_buffer.speech_started", "item_id": c.item, "audio_start_ms": c.total / 32})
		}
		c.buffered += len(pcm)
		c.total += len(pcm)
		if c.buffered >= 32000 {
			c.commit(true)
		}
	case "input_audio_buffer.commit":
		if c.item == "" {
			c.reject(cmd.ID)
			return
		}
		c.commit(false)
	case "input_audio_buffer.clear":
		c.item, c.buffered = "", 0
	case "response.create":
		if c.response != "" {
			c.reject(cmd.ID)
			return
		}
		c.speak(c.nextText())
	case "response.cancel":
		if c.response == "" {
			c.reject(cmd.ID)
			return
		}
		c.finish("cancelled")
	}
}

func (c *conversation) commit(automatic bool) {
	const answer = "我用 Redis 缓存热点数据，通过压测观察了 QPS 和错误率。"
	if automatic {
		c.send(event{"type": "input_audio_buffer.speech_stopped", "item_id": c.item, "audio_end_ms": c.total / 32})
	}
	c.send(event{"type": "input_audio_buffer.committed", "item_id": c.item})
	c.send(event{"type": "conversation.item.input_audio_transcription.completed", "item_id": c.item, "transcript": answer})
	c.item, c.buffered = "", 0
	if automatic {
		if c.response != "" {
			c.finish("cancelled")
		}
		c.speak("嗯，明白。")
	}
}

func (c *conversation) nextText() string {
	switch {
	case strings.Contains(c.instructions, "当前提纲（已问过）："):
		return "嗯，明白。"
	case strings.Contains(c.instructions, "当前提纲（收尾）："):
		return "谢谢你的回答，面试到这里结束。"
	}
	_, tail, _ := strings.Cut(c.instructions, "当前提纲（待问）：")
	text, _, _ := strings.Cut(tail, "\n")
	text = strings.TrimSpace(text)
	if text == "" {
		return "请介绍一下这段项目经历。"
	}
	return text
}

var silentPCM = base64.StdEncoding.EncodeToString(make([]byte, 24000*2/10))

func (c *conversation) speak(text string) {
	c.response, c.text = c.id("response-"), text
	c.send(event{"type": "response.created", "response": event{"id": c.response}})
	c.send(event{"type": "response.audio.delta", "response_id": c.response, "delta": silentPCM})
	c.done = time.After(40 * time.Millisecond)
}

func (c *conversation) finish(status string) {
	outputTokens, audioTokens := 24, 18
	if status == "cancelled" {
		outputTokens, audioTokens = 10, 4
	}
	c.send(event{"type": "response.audio_transcript.done", "response_id": c.response, "transcript": c.text})
	c.send(event{"type": "response.done", "response": event{
		"id": c.response, "status": status,
		"usage": event{
			"input_tokens": 40, "output_tokens": outputTokens,
			"input_tokens_details":  event{"text_tokens": 30, "audio_tokens": 10},
			"output_tokens_details": event{"text_tokens": 6, "audio_tokens": audioTokens},
		},
	}})
	c.response, c.text, c.done = "", "", nil
}
