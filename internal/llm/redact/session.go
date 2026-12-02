package redact

import (
	"context"
	"errors"
	"maps"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

var ErrUnknownPlaceholder = errors.New("文本含有未知或格式不正确的占位符")

var tokenPattern = regexp.MustCompile(`^⟦([A-Z][A-Z0-9]*)_([1-9][0-9]*)⟧$`)

// Options 提供无法只靠格式可靠识别的公开名称、全名和个人主页。
type Options struct {
	Organizations []string
	Schools       []string
	Names         []string
	PersonalHosts []string
}

type entryValue struct {
	category string
	value    string
}

// Session 保留一个范围内已经加载和新建的对照项，可供模型流式还原整句。
type Session struct {
	mu       sync.Mutex
	scope    Scope
	store    Store
	sealer   Sealer
	registry map[string]string
	rules    rules
	entries  map[string]Entry
	values   map[string]string
	tokens   map[entryValue]string
	last     map[string]uint64
}

var _ Restorer = (*Session)(nil)

// Open 从存储恢复指定范围，并读取当前登记值。登记资料更新后可重新打开。
func Open(ctx context.Context, scope Scope, store Store, registry Registry, sealer Sealer, options Options) (*Session, error) {
	switch scope.Kind {
	case ScopeConversation, ScopeTask, ScopeInterview:
	default:
		return nil, errors.New("占位符范围的类型不正确")
	}
	if store == nil || registry == nil || sealer == nil {
		return nil, errors.New("脱敏需要对照表、登记库和加密器")
	}
	values, err := registry.Values(ctx)
	if err != nil {
		return nil, redactError("读取身份登记库失败", err)
	}
	s := &Session{
		scope: scope, store: store, sealer: sealer, registry: maps.Clone(values),
		rules:   buildRules(values, options),
		entries: make(map[string]Entry), values: make(map[string]string),
		tokens: make(map[entryValue]string), last: make(map[string]uint64),
	}
	if err := s.reload(ctx); err != nil {
		return nil, err
	}
	return s, nil
}

// Mask 先持久化占位符再返回，失败时调用方应停止发送。
func (s *Session) Mask(ctx context.Context, text string) (string, error) {
	return s.mask(ctx, text, false)
}

// MaskWithNames 同时匹配导入原文中确认的姓名和身份字段，避免姓名遮住网址的一部分后漏掉其余部分。
func (s *Session) MaskWithNames(ctx context.Context, text string, names ...*regexp.Regexp) (string, error) {
	return s.mask(ctx, text, false, names...)
}

// MaskCode 仅替换代码里的账号和个人主页，供另有密钥扫描的调用方使用。
func (s *Session) MaskCode(ctx context.Context, text string) (string, error) {
	return s.mask(ctx, text, true)
}

func (s *Session) mask(ctx context.Context, text string, accountsOnly bool, names ...*regexp.Regexp) (string, error) {
	matches := s.rules.find(text, accountsOnly, false, names...)
	s.mu.Lock()
	defer s.mu.Unlock()
	var out strings.Builder
	last := 0
	for _, match := range matches {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		token, err := s.token(ctx, match.category, text[match.start:match.end])
		if err != nil {
			return "", err
		}
		out.WriteString(text[last:match.start])
		out.WriteString(token)
		last = match.end
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	out.WriteString(text[last:])
	return out.String(), nil
}

func (s *Session) token(ctx context.Context, category, value string) (string, error) {
	key := entryValue{category: category, value: value}
	if token := s.tokens[key]; token != "" {
		return token, nil
	}
	entry := Entry{Category: category}
	switch {
	case isPublic(category):
		entry.Plain = value
	case s.rules.keys[value] != "":
		entry.RegistryKey = s.rules.keys[value]
	default:
		sealed, err := s.sealer.Seal([]byte(value))
		if err != nil {
			return "", redactError("加密占位符原文失败", err)
		}
		if len(sealed) == 0 {
			return "", errors.New("占位符密文为空")
		}
		entry.Sealed = sealed
	}

	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		number := s.last[category] + 1
		if number == 0 {
			return "", errors.New("占位符编号已用尽")
		}
		entry.Token = "⟦" + category + "_" + strconv.FormatUint(number, 10) + "⟧"
		err := s.store.Save(ctx, s.scope, entry)
		if err == nil {
			s.add(entry, number, value)
			return entry.Token, nil
		}
		// 保存可能与同一范围的另一会话撞号，也可能已经提交。
		if reloadErr := s.reload(ctx); reloadErr != nil {
			return "", reloadErr
		}
		if token := s.tokens[key]; token != "" {
			return token, nil
		}
		if s.last[category] < number {
			return "", redactError("保存占位符对照失败", err)
		}
	}
}

func (s *Session) reload(ctx context.Context) error {
	entries, err := s.store.Load(ctx, s.scope)
	if err != nil {
		return redactError("读取占位符对照失败", err)
	}
	for _, entry := range entries {
		if _, seen := s.entries[entry.Token]; seen {
			continue
		}
		parts := tokenPattern.FindStringSubmatch(entry.Token)
		if parts == nil || parts[1] != entry.Category {
			return errors.New("占位符对照的格式不正确")
		}
		number, err := strconv.ParseUint(parts[2], 10, 64)
		if err != nil {
			return redactError("占位符对照的编号不正确", err)
		}
		value, err := s.value(entry)
		if err != nil {
			return err
		}
		s.add(entry, number, value)
	}
	return nil
}

func (s *Session) value(entry Entry) (string, error) {
	switch {
	case entry.Plain != "" && entry.RegistryKey == "" && len(entry.Sealed) == 0:
		if !isPublic(entry.Category) {
			return "", errors.New("身份类占位符的对照含有明文")
		}
		return entry.Plain, nil
	case entry.Plain == "" && entry.RegistryKey != "" && len(entry.Sealed) == 0:
		// 登记键删除后仍保留编号，其他占位符可以照常使用。
		return s.registry[entry.RegistryKey], nil
	case entry.Plain == "" && entry.RegistryKey == "" && len(entry.Sealed) != 0:
		value, err := s.sealer.Open(entry.Sealed)
		if err != nil {
			return "", redactError("解密占位符原文失败", err)
		}
		return string(value), nil
	default:
		return "", errors.New("占位符对照的存储形式不正确")
	}
}

func (s *Session) add(entry Entry, number uint64, value string) {
	s.entries[entry.Token] = entry
	s.last[entry.Category] = max(s.last[entry.Category], number)
	if value != "" {
		s.values[entry.Token] = value
		key := entryValue{category: entry.Category, value: value}
		previous := s.tokens[key]
		// 旧登记键可能已指向同一个值，始终复用最早的编号。
		if previous == "" || len(entry.Token) < len(previous) || len(entry.Token) == len(previous) && entry.Token < previous {
			s.tokens[key] = entry.Token
		}
	}
}

// Restore 还原当前会话认识的占位符，其余原样保留并报告错误。
func (s *Session) Restore(text string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return replaceTokens(text, func(token string) (string, error) {
		if value := s.values[token]; value != "" {
			return value, nil
		}
		return token, ErrUnknownPlaceholder
	})
}

func isPublic(category string) bool {
	return category == "ORG" || category == "SCHOOL"
}

type operationError struct {
	message string
	cause   error
}

// 底层错误有时包含参数原文，错误消息必须能安全写入日志。
func (e operationError) Error() string { return e.message }
func (e operationError) Unwrap() error { return e.cause }

func redactError(message string, cause error) error {
	return operationError{message: message, cause: cause}
}
