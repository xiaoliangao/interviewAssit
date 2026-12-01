package voice

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type clientEvent struct {
	Type    string         `json:"type"`
	ID      string         `json:"event_id,omitempty"`
	Session map[string]any `json:"session,omitempty"`
	Audio   string         `json:"audio,omitempty"`
}

type responseEvent struct {
	ID     string         `json:"id"`
	Status string         `json:"status"`
	Usage  *realtimeUsage `json:"usage"`
	Output []struct {
		Content []struct {
			Transcript string `json:"transcript"`
		} `json:"content"`
	} `json:"output"`
}

type serverEvent struct {
	Type       string        `json:"type"`
	Item       string        `json:"item_id"`
	ResponseID string        `json:"response_id"`
	Response   responseEvent `json:"response"`
	Delta      string        `json:"delta"`
	Text       string        `json:"text"`
	Stash      string        `json:"stash"`
	Transcript string        `json:"transcript"`
	Error      struct {
		EventID string `json:"event_id"`
	} `json:"error"`
}

type realtimeConn struct {
	socket *websocket.Conn
	events chan serverEvent
	cancel context.CancelFunc
	nextID int
}

func (s *Service) dial(ctx, readParent context.Context, model string) (*realtimeConn, error) {
	headers := make(http.Header)
	endpoint := s.config.Endpoint
	if endpoint == "" {
		config, err := s.bailian()
		if err != nil {
			return nil, err
		}
		endpoint = "wss://" + config.WorkspaceID + ".cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime"
		headers.Set("Authorization", "Bearer "+config.APIKey)
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.User != nil || (u.Scheme != "ws" && u.Scheme != "wss") {
		return nil, errors.New("实时语音地址无效")
	}
	if s.config.Endpoint != "" {
		ip := net.ParseIP(u.Hostname())
		if u.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return nil, errors.New("实时语音测试地址须为本机地址")
		}
	}
	query := u.Query()
	query.Set("model", model)
	u.RawQuery = query.Encode()
	dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(dialCtx, u.String(), &websocket.DialOptions{
		HTTPHeader: headers,
		HTTPClient: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	})
	if err != nil {
		return nil, errors.New("无法连接百炼实时语音")
	}
	socket.SetReadLimit(2 << 20)
	readCtx, stop := context.WithCancel(readParent)
	c := &realtimeConn{socket: socket, events: make(chan serverEvent, 64), cancel: stop}
	go c.read(readCtx)
	return c, nil
}

func (c *realtimeConn) read(ctx context.Context) {
	defer close(c.events)
	for {
		kind, body, err := c.socket.Read(ctx)
		if err != nil {
			return
		}
		var event serverEvent
		if kind != websocket.MessageText || json.Unmarshal(body, &event) != nil {
			return
		}
		select {
		case c.events <- event:
		case <-ctx.Done():
			return
		}
	}
}

func (c *realtimeConn) close() {
	c.cancel()
	_ = c.socket.CloseNow()
}

func (c *realtimeConn) write(ctx context.Context, event clientEvent) (string, error) {
	c.nextID++
	event.ID = "voice_" + strconv.Itoa(c.nextID)
	timeout, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return event.ID, wsjson.Write(timeout, c.socket, event)
}
