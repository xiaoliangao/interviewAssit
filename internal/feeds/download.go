package feeds

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/web"
	"golang.org/x/net/html/charset"
)

type reader interface {
	FetchFeed(context.Context, web.FeedRequest) (web.FeedResponse, error)
}

type snapshot struct {
	name, version, etag, modified string
	entries                       []Entry
}

func date(s string) string {
	d, err := time.Parse(time.DateOnly, strings.TrimSpace(s))
	if err != nil {
		return ""
	}
	return d.Format(time.DateOnly)
}

func deadlineDate(raw string) string {
	s := strings.TrimSpace(raw)
	for _, layout := range []string{time.DateOnly, "2006/1/2", "2006年1月2日"} {
		if d, err := time.Parse(layout, s); err == nil && d.Year() > 0 {
			return d.Format(time.DateOnly)
		}
	}
	return ""
}

func publicLink(raw string, base *url.URL) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if base != nil {
		u = base.ResolveReference(u)
	}
	if u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || browser.CheckHostLiteral(u.Hostname(), false) != nil {
		return ""
	}
	return u.String()
}

func careerURL(raw string) bool {
	if browser.ValidateURL(raw, false) != nil {
		return false
	}
	u, _ := url.Parse(raw)
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	return strings.Contains(host, ".") && host != "mp.weixin.qq.com" && !strings.HasSuffix(host, ".mp.weixin.qq.com") && browser.PlatformOf(raw) != jobs.PlatformBOSS
}

func downloadRSS(ctx context.Context, r reader, src Source) (snapshot, error) {
	res, err := r.FetchFeed(ctx, web.FeedRequest{URL: src.URL, MaxBytes: web.MaxFeedBytes, Timeout: web.FeedTimeout, ETag: src.ETag, LastModified: src.LastModified})
	if err != nil {
		return snapshot{}, err
	}
	if res.Status == http.StatusNotModified {
		if src.ETag == "" && src.LastModified == "" {
			return snapshot{}, errors.New("订阅首次读取未返回内容")
		}
		etag := first(res.ETag, src.ETag)
		modified := first(res.LastModified, src.LastModified)
		return snapshot{version: first(etag, modified), etag: etag, modified: modified}, nil
	}
	base, err := url.Parse(res.URL)
	if err != nil {
		return snapshot{}, err
	}
	out, err := parseRSS(res.Body, base)
	out.etag, out.modified = res.ETag, res.LastModified
	out.version = res.ETag
	if out.version == "" {
		out.version = res.LastModified
	}
	return out, err
}

type xmlItem struct {
	GUID  string `xml:"guid"`
	ID    string `xml:"id"`
	Title string `xml:"title"`
	Links []struct {
		Text string `xml:",chardata"`
		Href string `xml:"href,attr"`
		Rel  string `xml:"rel,attr"`
	} `xml:"link"`
	Published   string `xml:"published"`
	PubDate     string `xml:"pubDate"`
	Updated     string `xml:"updated"`
	Description string `xml:"description"`
	Summary     string `xml:"summary"`
	Extensions  []struct {
		XMLName xml.Name
		Value   string `xml:",chardata"`
	} `xml:",any"`
}

// 扩展按 URI 识别，发布方可以更换前缀，其他订阅也可能使用相同的字段名。
func (item xmlItem) applyCampus(e *Entry, base *url.URL) {
	var source, deadline string
	var locations []string
	for _, field := range item.Extensions {
		if field.XMLName.Space != "https://campus-feed.invalid/ns/1" {
			continue
		}
		value := strings.TrimSpace(field.Value)
		switch field.XMLName.Local {
		case "company":
			e.Company = value
		case "position":
			e.Position = value
		case "job_type":
			e.JobType = value
		case "cohort":
			e.Cohort = value
		case "degree":
			e.Degree = value
		case "ownership":
			e.Ownership = value
		case "industry":
			e.Industry = value
		case "location":
			if value != "" {
				locations = append(locations, value)
			}
		case "update_date":
			e.UpdateDate = first(date(value), e.UpdateDate)
		case "deadline":
			deadline = value
		case "deadline_raw":
			e.DeadlineRaw = value
		case "apply_url":
			e.ApplyURL = publicLink(value, base)
		case "email":
			e.Email = value
		case "announcement_url":
			e.AnnouncementURL = publicLink(value, base)
		case "notes":
			e.Notes = value
		case "source":
			source = value
		default:
			continue
		}
		e.Source = &source
	}
	if e.Source == nil {
		return
	}
	e.Location = strings.Join(locations, "、")
	if deadline != "" {
		e.Deadline = date(deadline)
	} else {
		e.Deadline = deadlineDate(e.DeadlineRaw)
	}
}

func parseRSS(body []byte, base *url.URL) (snapshot, error) {
	var feed struct {
		XMLName xml.Name
		Title   string `xml:"title"`
		Channel *struct {
			Title string    `xml:"title"`
			Items []xmlItem `xml:"item"`
		} `xml:"channel"`
		Entries []xmlItem `xml:"entry"`
	}
	decoder := xml.NewDecoder(bytes.NewReader(body))
	decoder.CharsetReader = charset.NewReaderLabel
	if decoder.Decode(&feed) != nil {
		return snapshot{}, errors.New("订阅 XML 格式无效")
	}
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return snapshot{}, errors.New("订阅 XML 格式无效")
		}
		switch v := token.(type) {
		case xml.Comment, xml.ProcInst:
		case xml.CharData:
			if strings.TrimSpace(string(v)) != "" {
				return snapshot{}, errors.New("订阅结尾无效")
			}
		default:
			return snapshot{}, errors.New("订阅结尾无效")
		}
	}
	out := snapshot{name: strings.TrimSpace(feed.Title)}
	items := feed.Entries
	switch {
	case feed.XMLName.Local == "rss" && feed.Channel != nil:
		out.name = strings.TrimSpace(feed.Channel.Title)
		items = feed.Channel.Items
	case feed.XMLName.Local == "feed" && (feed.XMLName.Space == "http://www.w3.org/2005/Atom" || feed.XMLName.Space == ""):
	default:
		return snapshot{}, errors.New("此地址未提供 RSS 或 Atom 订阅")
	}
	seen := map[string]bool{}
	for _, item := range items {
		e := Entry{Title: strings.TrimSpace(item.Title), ExternalID: first(item.GUID, item.ID), Notes: first(item.Summary, item.Description)}
		for _, link := range item.Links {
			if link.Rel == "" || link.Rel == "alternate" {
				if e.Link = publicLink(first(link.Href, link.Text), base); e.Link != "" {
					break
				}
			}
		}
		e.ExternalID = first(e.ExternalID, e.Link)
		if e.ExternalID == "" {
			if e.Title == "" {
				continue
			}
			e.ExternalID = hash(e.Title)
		}
		if seen[e.ExternalID] {
			continue
		}
		seen[e.ExternalID] = true
		for _, layout := range []string{time.RFC3339, time.RFC1123Z, time.RFC1123, time.RFC822Z, time.RFC822, time.RFC850, time.DateOnly} {
			if t, err := time.Parse(layout, first(item.Published, item.PubDate, item.Updated)); err == nil {
				e.PublishedAt = t.UnixMilli()
				e.UpdateDate = t.Format(time.DateOnly)
				break
			}
		}
		item.applyCampus(&e, base)
		out.entries = append(out.entries, e)
	}
	return out, nil
}

func first(values ...string) string {
	for _, v := range values {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func hash(value any) string {
	body, _ := json.Marshal(value)
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}
