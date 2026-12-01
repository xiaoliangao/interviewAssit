package inbound

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"slices"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

const inbox = "INBOX"

var (
	errConnect      = errors.New("无法连接 IMAP 服务器，请检查地址、端口和网络")
	errAuth         = errors.New("邮箱地址或授权码不正确，请检查客户端授权码")
	errIMAPDisabled = errors.New("邮箱未开放 IMAP 访问，请检查邮箱服务设置")
	errInbox        = errors.New("无法以只读方式打开收件箱，请检查 IMAP 权限")
	errNetEaseID    = errors.New("网易邮箱拒绝客户端识别，请检查 IMAP 设置后重试")
	errReadMail     = errors.New("读取邮件失败，将在下次收取时重试")
	errUnavailable  = errors.New("当前模式未配置 IMAP 会话")
)

func dialTLS(ctx context.Context, address string) (net.Conn, error) {
	dialer := tls.Dialer{
		NetDialer: &net.Dialer{Timeout: 15 * time.Second},
		Config:    &tls.Config{MinVersion: tls.VersionTLS12},
	}
	return dialer.DialContext(ctx, "tcp", address)
}

type mailConnection struct {
	client *imapclient.Client
	stop   func() bool
}

func (m *mailConnection) close() {
	m.stop()
	_ = m.client.Close()
}

func (s *Service) connectMail(ctx context.Context, address, host, code string) (*mailConnection, error) {
	if s.deps.Dial == nil {
		return nil, errUnavailable
	}
	socket, err := s.deps.Dial(ctx, host)
	if err != nil {
		return nil, errConnect
	}
	conn := &mailConnection{client: imapclient.New(socket, nil)}
	conn.stop = context.AfterFunc(ctx, func() { _ = socket.Close() })
	if err := conn.client.WaitGreeting(); err != nil {
		conn.close()
		return nil, errConnect
	}
	if conn.client.Caps().Has(imap.CapLoginDisabled) {
		conn.close()
		return nil, errIMAPDisabled
	}
	if err := conn.client.Login(address, code).Wait(); err != nil {
		conn.close()
		return nil, loginError(err)
	}
	hostname, _, _ := net.SplitHostPort(host)
	if hostname == presets["163"] {
		// 网易要求 LOGIN 后、EXAMINE 前提供客户端身份。
		if _, err := conn.client.ID(&imap.IDData{Name: "Assit Interview", Version: "1"}).Wait(); err != nil {
			conn.close()
			return nil, errNetEaseID
		}
	}
	return conn, nil
}

func loginError(err error) error {
	var response *imap.Error
	if !errors.As(err, &response) {
		return errConnect
	}
	msg := strings.ToLower(response.Text)
	if strings.Contains(msg, "imap") && (strings.Contains(msg, "disabled") ||
		strings.Contains(msg, "not enabled") || strings.Contains(msg, "not open") ||
		strings.Contains(msg, "未开启") || strings.Contains(msg, "未开通")) {
		return errIMAPDisabled
	}
	return errAuth
}

func (s *Service) openInbox(ctx context.Context, address, host, code string) (*mailConnection, *imap.SelectData, error) {
	conn, err := s.connectMail(ctx, address, host, code)
	if err != nil {
		return nil, nil, err
	}
	selected, err := conn.client.Select(inbox, &imap.SelectOptions{ReadOnly: true}).Wait()
	if err != nil || selected.UIDValidity == 0 {
		conn.close()
		return nil, nil, errInbox
	}
	return conn, selected, nil
}

type sentLookup struct {
	open      func() (*mailConnection, error)
	conn      *mailConnection
	checked   bool
	available bool
	seen      map[string]bool
}

func (l *sentLookup) close() {
	if l.conn != nil {
		l.conn.close()
	}
}

func (l *sentLookup) containsAny(refs []string) (bool, error) {
	if len(refs) == 0 {
		return false, nil
	}
	if !l.checked {
		var err error
		l.conn, err = l.open()
		if err != nil {
			return false, err
		}
		l.available, err = selectSent(l.conn.client)
		if err != nil {
			return false, errReadMail
		}
		l.checked = true
		l.seen = make(map[string]bool)
	}
	if !l.available {
		return false, nil
	}
	for _, id := range refs {
		if strings.ContainsAny(id, "\r\n\x00") {
			continue
		}
		found, searched := l.seen[id]
		if !searched {
			results, err := l.conn.client.UIDSearch(&imap.SearchCriteria{
				Header: []imap.SearchCriteriaHeaderField{{Key: "Message-ID", Value: "<" + id + ">"}},
			}, nil).Wait()
			if err != nil {
				return false, errReadMail
			}
			if uids := results.AllUIDs(); len(uids) != 0 {
				matches, err := l.conn.client.Fetch(imap.UIDSetNum(uids...), &imap.FetchOptions{Envelope: true}).Collect()
				if err != nil {
					return false, errReadMail
				}
				found = slices.ContainsFunc(matches, func(m *imapclient.FetchMessageBuffer) bool {
					return m.Envelope != nil && m.Envelope.MessageID == id
				})
			}
			l.seen[id] = found
		}
		if found {
			return true, nil
		}
	}
	return false, nil
}

func selectSent(client *imapclient.Client) (bool, error) {
	options := &imap.ListOptions{ReturnSpecialUse: client.Caps().Has(imap.CapSpecialUse)}
	boxes, err := client.List("", "*", options).Collect()
	if err != nil {
		return false, err
	}
	var sent string
	for _, box := range boxes {
		if slices.Contains(box.Attrs, imap.MailboxAttrNoSelect) {
			continue
		}
		if slices.Contains(box.Attrs, imap.MailboxAttrSent) {
			sent = box.Mailbox
			break
		}
		name := box.Mailbox
		if last := strings.LastIndex(name, string(box.Delim)); last >= 0 {
			name = name[last+1:]
		}
		if sent == "" {
			switch strings.ToLower(name) {
			case "sent", "sent mail", "sent items", "sent messages", "已发送", "已寄出", "寄件備份", "已傳送":
				sent = box.Mailbox
			}
		}
	}
	if sent == "" {
		return false, nil
	}
	_, err = client.Select(sent, &imap.SelectOptions{ReadOnly: true}).Wait()
	return err == nil, err
}
