package inbound

import (
	"bytes"
	"io"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/emersion/go-message"
	"github.com/emersion/go-message/charset"
	"github.com/emersion/go-message/mail"
	"golang.org/x/net/html"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
)

func init() {
	charset.RegisterEncoding("gbk", simplifiedchinese.GBK)
	charset.RegisterEncoding("gb18030", simplifiedchinese.GB18030)
	charset.RegisterEncoding("big5", traditionalchinese.Big5)
}

const maxText = 512 << 10

type decodedMail struct {
	header                         mail.Header
	from, subject, body, messageID string
	references                     []string
}

func decodeMail(raw []byte) (decodedMail, bool) {
	reader, err := mail.CreateReader(bytes.NewReader(raw))
	if reader == nil || (err != nil && !message.IsUnknownCharset(err)) {
		return decodedMail{}, false
	}
	defer reader.Close()
	decoded := decodedMail{header: reader.Header}
	if from, _ := reader.Header.AddressList("From"); len(from) != 0 {
		decoded.from = strings.ToLower(from[0].Address)
	}
	decoded.subject, _ = reader.Header.Subject()
	decoded.subject = strings.TrimSpace(strings.ToValidUTF8(decoded.subject, "�"))
	decoded.messageID, _ = reader.Header.MessageID()
	refs, _ := reader.Header.MsgIDList("References")
	parents, _ := reader.Header.MsgIDList("In-Reply-To")
	decoded.references = append(refs, parents...)

	var plain, rich string
	for {
		part, err := reader.NextPart()
		if part == nil || (err != nil && !message.IsUnknownCharset(err)) {
			break
		}
		header, ok := part.Header.(*mail.InlineHeader)
		if !ok {
			continue
		}
		kind, _, _ := header.ContentType()
		switch kind {
		case "text/plain":
			if plain == "" {
				plain = partText(part.Body)
			}
		case "text/html":
			if rich == "" {
				rich = htmlText(partText(part.Body))
			}
		}
	}
	decoded.body = plain
	if decoded.body == "" {
		decoded.body = rich
	}
	return decoded, true
}

func partText(r io.Reader) string {
	data, _ := io.ReadAll(io.LimitReader(r, maxText))
	text := strings.ToValidUTF8(string(data), "�")
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	return strings.TrimSpace(text)
}

func htmlText(raw string) string {
	tokens := html.NewTokenizer(strings.NewReader(raw))
	var out strings.Builder
	var hidden string
	var link string
	for {
		switch tokens.Next() {
		case html.ErrorToken:
			return strings.TrimSpace(out.String())
		case html.TextToken:
			if hidden == "" {
				raw := string(tokens.Text())
				first, _ := utf8.DecodeRuneInString(raw)
				last, _ := utf8.DecodeLastRuneInString(raw)
				if unicode.IsSpace(first) {
					out.WriteByte(' ')
				}
				if words := strings.Fields(raw); len(words) > 0 {
					out.WriteString(strings.Join(words, " "))
					if unicode.IsSpace(last) {
						out.WriteByte(' ')
					}
				}
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			token := tokens.Token()
			if hidden != "" {
				continue
			}
			switch token.Data {
			case "script", "style", "head", "template", "title":
				hidden = token.Data
			case "a":
				link = ""
				for _, attr := range token.Attr {
					if attr.Key == "href" {
						u, err := url.Parse(attr.Val)
						if err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" && u.User == nil {
							link = u.String()
						}
					}
				}
			case "br", "p", "div", "li", "tr", "h1", "h2", "h3":
				out.WriteByte('\n')
			}
		case html.EndTagToken:
			tag, _ := tokens.TagName()
			if hidden != "" {
				if string(tag) == hidden {
					hidden = ""
				}
				continue
			}
			switch string(tag) {
			case "a":
				if link != "" {
					out.WriteString(" (" + link + ")")
					link = ""
				}
			case "p", "div", "li", "tr", "h1", "h2", "h3":
				out.WriteByte('\n')
			}
		}
	}
}
