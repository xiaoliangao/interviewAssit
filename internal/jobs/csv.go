package jobs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"

	"cv/internal/browser"
	"cv/internal/profile"
)

type ImportResult struct {
	Added   int `json:"added"`
	Updated int `json:"updated"`
	Skipped int `json:"skipped"`
}

var csvHeaders = map[string]string{
	"公司": "company", "company": "company",
	"岗位": "title", "职位": "title", "title": "title",
	"城市": "city", "地点": "city", "city": "city", "location": "city",
	"链接": "url", "url": "url",
	"截止": "deadline", "deadline": "deadline",
	"类型": "job_type", "type": "job_type", "job_type": "job_type",
}

func (s *Service) ImportCSV(ctx context.Context, path string) (ImportResult, error) {
	if err := ctx.Err(); err != nil {
		return ImportResult{}, err
	}
	content, err := os.ReadFile(path)
	if err != nil {
		return ImportResult{}, err
	}
	content = bytes.TrimPrefix(content, []byte{0xef, 0xbb, 0xbf})
	if !utf8.Valid(content) {
		content, err = simplifiedchinese.GBK.NewDecoder().Bytes(content)
		if err != nil || bytes.ContainsRune(content, utf8.RuneError) {
			return ImportResult{}, errors.New("CSV 须为 UTF-8 或 GBK 编码")
		}
	}
	reader := csv.NewReader(bytes.NewReader(content))
	reader.FieldsPerRecord = -1
	headers, err := reader.Read()
	if errors.Is(err, io.EOF) {
		return ImportResult{}, nil
	}
	if err != nil {
		return ImportResult{}, err
	}
	columns := make(map[string]int)
	for i, heading := range headers {
		key := csvHeaders[foldedText(heading)]
		if _, exists := columns[key]; key != "" && !exists {
			columns[key] = i
		}
	}

	source := filepath.Base(path)
	location := s.now().Location()
	var postings []Posting
	var result ImportResult
	occurrences := make(map[string]int)
	for {
		if err := ctx.Err(); err != nil {
			return ImportResult{}, err
		}
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return ImportResult{}, err
		}
		value := func(key string) string {
			if i, ok := columns[key]; ok && i < len(row) {
				return strings.TrimSpace(row[i])
			}
			return ""
		}
		company, title := value("company"), value("title")
		if company == "" || title == "" {
			result.Skipped++
			continue
		}
		deadline, err := csvDeadline(value("deadline"), location)
		if err != nil {
			line, _ := reader.FieldPos(0)
			return ImportResult{}, fmt.Errorf("CSV 第 %d 行：%w", line, err)
		}
		p := Posting{
			Platform: PlatformCSV, URL: value("url"), Company: company, Title: title, City: value("city"),
			JobType: csvJobType(value("job_type")), Source: FromCSV, SourceRef: source, Detail: Summary, Deadline: deadline,
		}
		if p.URL != "" {
			if ats := atsPlatform(browser.PlatformOf(p.URL)); ats != "" {
				p.Platform = ats
			}
		} else {
			// 没有平台身份时按文件内的同名岗位次序生成编号，逐条保留并支持重导。
			key := dedupeKey(NormalizeCompany(company), title, p.City)
			occurrences[key]++
			p.ExternalID = fmt.Sprintf("csv:%x", sha256.Sum256(fmt.Appendf(nil, "%q:%s:%d", source, key, occurrences[key])))
		}
		postings = append(postings, p)
	}
	upsert, err := s.Upsert(ctx, postings)
	if err != nil {
		return ImportResult{}, err
	}
	result.Added, result.Updated = len(upsert.Added), len(upsert.Updated)
	result.Skipped += len(upsert.Unchanged)
	return result, nil
}

func csvDeadline(value string, location *time.Location) (int64, error) {
	if value == "" {
		return 0, nil
	}
	if len(value) == 13 {
		if n, err := strconv.ParseInt(value, 10, 64); err == nil && n > 0 {
			return n, nil
		}
	}
	if at, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return at.UnixMilli(), nil
	}
	for _, layout := range []string{"2006-1-2 15:04", "2006/1/2 15:04", "2006-1-2 15:04:05", "2006/1/2 15:04:05"} {
		if at, err := time.ParseInLocation(layout, value, location); err == nil {
			return at.UnixMilli(), nil
		}
	}
	for _, layout := range []string{"2006-1-2", "2006/1/2", "2006年1月2日"} {
		if at, err := time.ParseInLocation(layout, value, location); err == nil {
			return at.AddDate(0, 0, 1).Add(-time.Millisecond).UnixMilli(), nil
		}
	}
	return 0, errors.New("截止日期格式无效")
}

func csvJobType(input string) profile.JobType {
	switch foldedText(input) {
	case "校招", "校园招聘", "campus":
		return profile.Campus
	case "实习", "实习生", "intern", "internship":
		return profile.Intern
	case "社招", "社会招聘", "social":
		return profile.Social
	default:
		return ""
	}
}
