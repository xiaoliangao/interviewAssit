package boss

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/outward"
)

var (
	ErrChatChanged          = errors.New("聊天有新消息，请更新草稿")
	ErrWrongThread          = errors.New("当前 BOSS 聊天和所选对象不符")
	ErrComposerOccupied     = errors.New("输入框已有内容，请先处理")
	ErrGreetingUnrecognized = errors.New("未能核对 BOSS 沟通窗口或发送控件")
	ErrPriorMessages        = errors.New("已经和这位招聘者沟通过")
	ErrImageLocked          = errors.New("对方回复后才能发送图片")
)

// 只接受由页面脚本白名单给出的控件名称，便于现场定位是哪一步失配。
type GreetingControlError struct {
	Control    string
	Candidates int
}

func (e *GreetingControlError) Error() string {
	return fmt.Sprintf("未能核对%s（候选 %d 个）", e.Control, e.Candidates)
}
func (e *GreetingControlError) Unwrap() error { return ErrGreetingUnrecognized }

type Thread struct {
	Key           string `json:"key"`
	URL           string `json:"url"`
	JobKey        string `json:"job_key,omitempty"`
	Label         string `json:"label,omitempty"`
	Unread        int    `json:"unread,omitempty"`
	LastMessageID string `json:"last_message_id,omitempty"`
}

type Message struct {
	ID        string `json:"id"`
	Direction string `json:"direction"`
	Kind      string `json:"kind"`
	Text      string `json:"text"`
	Time      int64  `json:"time"`
}

// MessageSignal 存放可变的聊天标记，发信回读仍使用原来的消息字段。
type MessageSignal struct {
	PeerRead bool   `json:"peer_read,omitempty"`
	Kind     string `json:"kind,omitempty"`
}

type Chat struct {
	ThreadKey   string                   `json:"thread_key"`
	JobKey      string                   `json:"job_key,omitempty"`
	Messages    []Message                `json:"messages"`
	ImageLocked bool                     `json:"image_locked"`
	Signals     map[string]MessageSignal `json:"message_signals,omitempty"`
}

const (
	ChatText   = "text"
	ChatResume = "resume"
	ChatImage  = "image"
)

type GreetingJob struct {
	Key     string
	URL     string
	Company string
	Title   string
}

type Content struct {
	Greeting  bool
	Job       *GreetingJob
	Kind      string
	Text      string
	VersionID int64
	Bytes     []byte
}

var threadKey = regexp.MustCompile(`^[a-zA-Z0-9_~:.-]{1,180}$`)

func (c *Client) validChatURL(address string) bool {
	if browser.ValidateURL(address, c.testMode) != nil {
		return false
	}
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	if fixtureURL(address, c.testMode) {
		return strings.HasPrefix(u.Path, "/collect/B-")
	}
	return browser.PlatformOf(address) == "boss" &&
		(u.Path == "/web/geek/chat" || strings.HasPrefix(u.Path, "/web/geek/chat/"))
}

// OpenChat 也占用一次页面读取额度。
func (c *Client) OpenChat(ctx context.Context, address string) (browser.Page, func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if !c.validChatURL(address) || c.open == nil {
		return nil, nil, errors.New("缺少有效的 BOSS 聊天地址或会话")
	}
	if err := c.gatePage(ctx); err != nil {
		return nil, nil, err
	}
	if c.db != nil {
		if err := c.reservePage(ctx, nil); err != nil {
			return nil, nil, err
		}
	}
	p, release, err := c.open(ctx, browser.SessionBoss, address, c.testMode)
	if err != nil {
		return nil, nil, err
	}
	if err := p.WaitIdle(ctx, 350*time.Millisecond); err != nil {
		release()
		return nil, nil, err
	}
	if err := c.chatPage(ctx, p); err != nil {
		release()
		return nil, nil, err
	}
	return p, release, nil
}

func (c *Client) chatPage(ctx context.Context, p browser.Page) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if p == nil || p.Session() != browser.SessionBoss {
		return errors.New("需要 BOSS 浏览器会话")
	}
	if browser.PlatformOf(p.URL()) != "boss" && !fixtureURL(p.URL(), c.testMode) {
		return errors.New("页面已离开 BOSS")
	}
	u, err := url.Parse(p.URL())
	if err != nil {
		return errors.New("BOSS 页面地址无效")
	}
	if securityPath.MatchString(u.Path) {
		kind := "captcha"
		if strings.Contains(u.Path, "slider") {
			kind = "slider"
		}
		return &browser.BlockedError{Platform: "boss", Kind: kind, Detail: "BOSS 要求安全验证"}
	}
	if loginPath.MatchString(u.Path) {
		return ErrLoginRequired
	}
	if err := c.tools.Detect(ctx, p); err != nil {
		var blocked *browser.BlockedError
		if errors.As(err, &blocked) {
			return &browser.BlockedError{Platform: "boss", Kind: blocked.Kind, Detail: blocked.Detail}
		}
		return err
	}
	if !c.validChatURL(p.URL()) {
		return &browser.StructureError{Platform: "boss", Expected: "聊天页"}
	}
	return nil
}

type chatRequest struct {
	Address  string    `json:"address,omitempty"`
	Greeting bool      `json:"greeting,omitempty"`
	JobKey   string    `json:"job_key,omitempty"`
	Company  string    `json:"company,omitempty"`
	Title    string    `json:"title,omitempty"`
	Op       string    `json:"op"`
	Thread   string    `json:"thread,omitempty"`
	Before   []Message `json:"before"`
	Kind     string    `json:"kind,omitempty"`
	Text     string    `json:"text,omitempty"`
	File     string    `json:"file,omitempty"`
	Name     string    `json:"name,omitempty"`
	Size     int       `json:"size,omitempty"`
	Existing []string  `json:"existing"`
	Click    bool      `json:"click,omitempty"`
}

type chatResult struct {
	Replied     *bool                    `json:"replied"`
	RepliedAt   int64                    `json:"replied_at"`
	Reason      string                   `json:"reason"`
	Candidates  int                      `json:"candidates"`
	ChatURL     string                   `json:"chat_url"`
	Status      string                   `json:"status"`
	Block       string                   `json:"block"`
	JobKey      string                   `json:"job_key"`
	ImageLocked bool                     `json:"image_locked"`
	Existing    []string                 `json:"existing"`
	Threads     []Thread                 `json:"threads"`
	Messages    []Message                `json:"messages"`
	Signals     map[string]MessageSignal `json:"message_signals"`
}

func (c *Client) chatEval(ctx context.Context, p browser.Page, in chatRequest) (chatResult, error) {
	var out chatResult
	if err := evaluate(ctx, p, "boss-chat", in, &out); err != nil {
		return out, err
	}
	switch out.Status {
	case "ok", "clicked", "automatic", "close_popup", "continue_job":
		return out, nil
	case "changed":
		return out, ErrChatChanged
	case "unrecognized":
		if out.Reason != "" {
			return out, &GreetingControlError{out.Reason, out.Candidates}
		}
		return out, ErrGreetingUnrecognized
	case "prior_messages":
		return out, ErrPriorMessages
	case "occupied":
		return out, ErrComposerOccupied
	case "image_locked":
		return out, ErrImageLocked
	case "not_clicked":
		return out, browser.ErrNotClicked
	case "blocked":
		if out.Block == "login" {
			return out, ErrLoginRequired
		}
		return out, &browser.BlockedError{Platform: "boss", Kind: out.Block, Detail: "BOSS 聊天页提示"}
	case "wrong_thread":
		return out, ErrWrongThread
	default:
		return out, &browser.StructureError{Platform: "boss", Expected: "可识别的聊天记录或控件"}
	}
}

func (c *Client) Threads(ctx context.Context, p browser.Page) ([]Thread, error) {
	if err := c.chatPage(ctx, p); err != nil {
		return nil, err
	}
	out, err := c.chatEval(ctx, p, chatRequest{Op: "threads"})
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(out.Threads, func(t Thread) bool {
		return !threadKey.MatchString(t.Key) || !c.validChatURL(t.URL)
	}), nil
}

// SelectThread 只会在已打开的聊天页点选唯一对应的会话项。
func (c *Client) SelectThread(ctx context.Context, p browser.Page, key string) error {
	if !threadKey.MatchString(key) {
		return ErrWrongThread
	}
	if err := c.chatPage(ctx, p); err != nil {
		return err
	}
	out, err := c.chatEval(ctx, p, chatRequest{Op: "read", Thread: key})
	if err == nil && out.Status == "ok" {
		return nil
	}
	var missing *browser.StructureError
	if !errors.Is(err, ErrWrongThread) && !errors.As(err, &missing) {
		return err
	}
	if err := c.gatePage(ctx); err != nil {
		return err
	}
	step, err := c.chatEval(ctx, p, chatRequest{Op: "select", Thread: key})
	if err != nil {
		return err
	}
	if err := c.finishThreadSwitch(ctx, p, step); err != nil {
		return err
	}
	_, err = c.Read(ctx, p, key)
	return err
}

func (c *Client) Read(ctx context.Context, p browser.Page, key string) (Chat, error) {
	if !threadKey.MatchString(key) {
		return Chat{}, errors.New("BOSS 会话编号无效")
	}
	if err := c.chatPage(ctx, p); err != nil {
		return Chat{}, err
	}
	out, err := c.chatEval(ctx, p, chatRequest{Op: "read", Thread: key})
	if err == nil && out.Messages == nil {
		err = browser.ErrScriptResult
	}
	return Chat{ThreadKey: key, JobKey: out.JobKey, Messages: out.Messages, ImageLocked: out.ImageLocked, Signals: out.Signals}, err
}

func (c *Client) Stage(ctx context.Context, p browser.Page, before Chat, content Content) error {
	return c.writeChat(ctx, p, before, content, false)
}

func (c *Client) Send(ctx context.Context, p browser.Page, before Chat, content Content, action outward.Action) error {
	if action.State != outward.Intended || action.ID <= 0 || action.TaskID <= 0 || !contentAllowed(content.Kind, action.Kind) {
		return outward.ErrNotRunnable
	}
	return c.writeChat(ctx, p, before, content, true)
}

func contentAllowed(kind string, action outward.Kind) bool {
	return (kind == ChatText && (action == outward.Greet || action == outward.Chat)) ||
		((kind == ChatResume || kind == ChatImage) && action == outward.SendResume)
}

func (c *Client) writeChat(ctx context.Context, p browser.Page, before Chat, content Content, click bool) error {
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	input := chatRequest{Thread: before.ThreadKey, Before: before.Messages, Kind: content.Kind, Text: content.Text}
	input.Greeting = content.Greeting
	if j := content.Job; j != nil {
		input.JobKey, input.Company, input.Title = j.Key, j.Company, j.Title
	}
	if !threadKey.MatchString(input.Thread) || input.Before == nil {
		return errors.Join(browser.ErrNotClicked, ErrChatChanged)
	}
	if err := c.waitChatAction(ctx, click); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := c.chatPage(ctx, p); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if content.Kind == ChatText {
		input.Op = "stage"
		if click {
			input.Op = "send"
		}
		return c.finalChatStep(ctx, p, input, click)
	}

	name, err := attachmentName(content)
	if err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	input.Op = "open_attachment"
	if _, err := c.chatEval(ctx, p, input); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := p.WaitIdle(ctx, 200*time.Millisecond); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := c.chatPage(ctx, p); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := c.waitChatAction(ctx, click); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	input.Op, input.Name = "upload_attachment", name
	input.File, input.Size = base64.StdEncoding.EncodeToString(content.Bytes), len(content.Bytes)
	out, err := c.chatEval(ctx, p, input)
	if err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	// 平台上传附件及 DOM 读回均完成以后，才允许发送。
	if err := p.WaitIdle(ctx, 500*time.Millisecond); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := c.chatPage(ctx, p); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	if err := c.waitChatAction(ctx, click); err != nil {
		return errors.Join(browser.ErrNotClicked, err)
	}
	input.Op, input.File, input.Click = "finish_attachment", "", click
	input.Existing = append([]string{}, out.Existing...)
	return c.finalChatStep(ctx, p, input, click)
}

func (c *Client) finalChatStep(ctx context.Context, p browser.Page, input chatRequest, click bool) error {
	out, err := c.chatEval(ctx, p, input)
	if err != nil {
		// 浏览器执行失败时，缺少没有点击的证据。
		if out.Status != "" {
			if input.JobKey != "" && out.Status == "not_clicked" {
				err = ErrGreetingUnrecognized
			}
			return errors.Join(browser.ErrNotClicked, err)
		}
		return err
	}
	if click && out.Status != "clicked" {
		return browser.ErrNotClicked
	}
	return nil
}

func attachmentName(content Content) (string, error) {
	switch {
	case content.VersionID > 0 && content.Kind == ChatResume && bytes.HasPrefix(content.Bytes, []byte("%PDF-")):
		return fmt.Sprintf("定制简历-%d.pdf", content.VersionID), nil
	case content.VersionID > 0 && content.Kind == ChatImage && bytes.HasPrefix(content.Bytes, []byte("\x89PNG\r\n\x1a\n")):
		return fmt.Sprintf("简历首页-%d.png", content.VersionID), nil
	default:
		return "", errors.New("缺少有效的定制简历附件")
	}
}

func (c *Client) waitChatAction(ctx context.Context, background bool) error {
	if !background {
		if gate, ok := c.gate.(interface {
			WaitForeground(context.Context, string) error
		}); ok {
			return gate.WaitForeground(ctx, "boss")
		}
	}
	return c.gatePage(ctx)
}
