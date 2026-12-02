// Package sentlog 保存隐私页展示的、已脱敏的模型发送内容。
package sentlog

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxRecords = 300
	maxBytes   = 20 << 20
)

type Part struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

type SentRecord struct {
	At           int64  `json:"at"`
	Task         string `json:"task"`
	Provider     string `json:"provider"`
	Model        string `json:"model"`
	Replacements int    `json:"replacements"`
	InputTokens  *int64 `json:"input_tokens"`
	OutputTokens *int64 `json:"output_tokens"`
	Parts        []Part `json:"parts"`
}

type rowHeader struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

type usage struct {
	InputTokens  *int64 `json:"input_tokens"`
	OutputTokens *int64 `json:"output_tokens"`
}

type position struct{ offset, size int64 }

type sentEntry struct {
	id string
	at int64
	position
}

// 每段只索引行的位置。读隐私页时才加载所选请求及其最后一条用量。
type segment struct {
	path         string
	size         int64
	needsNewline bool
	sent         []sentEntry
	usage        map[string]position
}

type Log struct {
	dir        string
	now        func() time.Time
	mu         sync.Mutex
	segments   map[string]*segment
	checkedDay string
}

func Open(root string, now func() time.Time) (*Log, error) {
	if root == "" || now == nil {
		return nil, errors.New("模型发送记录需要数据目录和时钟")
	}
	old, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	for _, e := range old {
		if !e.IsDir() && (e.Name() == "model-sent.jsonl" || strings.HasPrefix(e.Name(), ".model-sent-")) {
			if err := os.Remove(filepath.Join(root, e.Name())); err != nil {
				return nil, err
			}
		}
	}
	l := &Log{dir: filepath.Join(root, "model-sent"), now: now, segments: make(map[string]*segment)}
	if err := os.Mkdir(l.dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(l.dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("模型发送记录需要私有目录")
	}
	if err := os.Chmod(l.dir, 0700); err != nil {
		return nil, err
	}
	files, err := os.ReadDir(l.dir)
	if err != nil {
		return nil, err
	}
	today := now()
	for _, f := range files {
		day, ok := strings.CutSuffix(f.Name(), ".jsonl")
		if !ok {
			continue
		}
		if _, err := time.Parse(time.DateOnly, day); err != nil {
			continue
		}
		if !f.Type().IsRegular() {
			return nil, errors.New("模型发送记录分段必须是普通文件")
		}
		s := l.newSegment(day)
		// 过期段可以直接删除，启动时无需扫描正文。
		if day >= oldestDay(today) {
			if err := s.load(); err != nil {
				return nil, err
			}
		}
	}
	if err := l.clean(today); err != nil {
		return nil, err
	}
	return l, nil
}

func (l *Log) newSegment(day string) *segment {
	s := &segment{path: filepath.Join(l.dir, day+".jsonl"), usage: make(map[string]position)}
	l.segments[day] = s
	return s
}

func (s *segment) load() error {
	f, err := os.Open(s.path)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := f.Chmod(0600); err != nil {
		return err
	}
	r := bufio.NewReader(f)
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			p := position{s.size, int64(len(line))}
			s.size += p.size
			s.needsNewline = line[len(line)-1] != '\n'
			var h struct {
				rowHeader
				At int64 `json:"at"`
			}
			if json.Unmarshal(line, &h) == nil && h.ID != "" {
				switch h.Kind {
				case "sent":
					s.addSent(sentEntry{h.ID, h.At, p})
				case "usage":
					s.usage[h.ID] = p
				}
			}
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (s *segment) addSent(e sentEntry) {
	// 同一毫秒按写入顺序显示，时钟回拨仍按发送时间排序。
	i := sort.Search(len(s.sent), func(i int) bool { return s.sent[i].at > e.at })
	s.sent = slices.Insert(s.sent, i, e)
}

func oldestDay(now time.Time) string { return now.AddDate(0, 0, -13).Format(time.DateOnly) }

func (l *Log) clean(now time.Time) error {
	today := now.Format(time.DateOnly)
	if today == l.checkedDay {
		return nil
	}
	days := slices.Sorted(maps.Keys(l.segments))
	var size int64
	var count int
	for _, s := range l.segments {
		size += s.size
		count += len(s.sent)
	}
	cutoff := oldestDay(now)
	for i, day := range days {
		if day >= cutoff && (i == len(days)-1 || count <= maxRecords && size <= maxBytes) {
			break
		}
		s := l.segments[day]
		if err := os.Remove(s.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		delete(l.segments, day)
		count -= len(s.sent)
		size -= s.size
	}
	l.checkedDay = today
	return nil
}

func (s *segment) appendRow(row any) (position, error) {
	data, err := json.Marshal(row)
	if err != nil {
		return position{}, err
	}
	data = append(data, '\n')
	start := s.size
	if s.needsNewline {
		// 崩溃可能留下半行，只补分隔符，后续完整行仍可独立读取。
		data = append([]byte{'\n'}, data...)
		start++
	}
	f, err := os.OpenFile(s.path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0600)
	if err != nil {
		return position{}, err
	}
	n, err := f.Write(data)
	s.size += int64(n)
	if n > 0 {
		s.needsNewline = data[n-1] != '\n'
	}
	if err == nil {
		err = f.Sync()
	}
	return position{start, s.size - start}, errors.Join(err, f.Close())
}

// 用量归入原请求所在段，跨午夜返回也能合并。随机标识在应用重启后仍可独立生成。
type ticket struct{ day, id string }

func (l *Log) start(record SentRecord) (ticket, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	record.At = now.UnixMilli()
	t := ticket{now.Format(time.DateOnly), rand.Text()}
	s := l.segments[t.day]
	if s == nil {
		s = l.newSegment(t.day)
		// 新一天首次写入后，把新段也计入配额。
		l.checkedDay = ""
	}
	row := struct {
		rowHeader
		SentRecord
	}{rowHeader{"sent", t.id}, record}
	p, err := s.appendRow(row)
	if err != nil {
		return ticket{}, err
	}
	s.addSent(sentEntry{t.id, record.At, p})
	return t, l.clean(now)
}

func (l *Log) finish(t ticket, tokens usage) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.clean(l.now()); err != nil {
		return err
	}
	s := l.segments[t.day]
	// 很久才完成的请求可能已整段清理。
	if s == nil {
		return nil
	}
	p, err := s.appendRow(struct {
		rowHeader
		usage
	}{rowHeader{"usage", t.id}, tokens})
	if err != nil {
		return err
	}
	s.usage[t.id] = p
	return nil
}

func (l *Log) Recent(limit int) ([]SentRecord, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.clean(l.now()); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > maxRecords {
		limit = maxRecords
	}
	out := []SentRecord{}
	days := slices.Sorted(maps.Keys(l.segments))
	for _, day := range slices.Backward(days) {
		s := l.segments[day]
		if len(s.sent) == 0 {
			continue
		}
		records, err := s.recent(limit - len(out))
		if err != nil {
			return nil, err
		}
		out = append(out, records...)
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

func (s *segment) recent(limit int) ([]SentRecord, error) {
	f, err := os.Open(s.path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := make([]SentRecord, 0, min(limit, len(s.sent)))
	decode := func(p position, dst any) error {
		return json.NewDecoder(io.NewSectionReader(f, p.offset, p.size)).Decode(dst)
	}
	for _, e := range slices.Backward(s.sent) {
		var record SentRecord
		if err := decode(e.position, &record); err != nil {
			return nil, err
		}
		if p, ok := s.usage[e.id]; ok {
			var tokens usage
			if err := decode(p, &tokens); err != nil {
				return nil, err
			}
			record.InputTokens, record.OutputTokens = tokens.InputTokens, tokens.OutputTokens
		}
		out = append(out, record)
		if len(out) == limit {
			break
		}
	}
	return out, nil
}
