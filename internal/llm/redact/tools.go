package redact

import (
	"bytes"
	"encoding/json"
	"errors"
)

type ToolDestination uint8

const (
	LocalTool ToolDestination = iota + 1
	ExternalTool
)

var (
	ErrExternalIdentity     = errors.New("联网工具参数中含有身份信息占位符，请改写参数并移除身份信息后再试")
	ErrInvalidToolArguments = errors.New("工具参数必须是无键名冲突的 JSON 对象")
)

// PrepareToolArgs 处理 JSON 中的字符串和键名，调用方须在工具表里标明是否外发。
func (s *Session) PrepareToolArgs(args json.RawMessage, destination ToolDestination) (json.RawMessage, error) {
	if destination != LocalTool && destination != ExternalTool {
		return nil, errors.New("工具参数的目标类型不正确")
	}
	if !json.Valid(args) {
		return nil, ErrInvalidToolArguments
	}
	decoder := json.NewDecoder(bytes.NewReader(args))
	decoder.UseNumber()
	root, err := decoder.Token()
	if err != nil || root != json.Delim('{') {
		return nil, ErrInvalidToolArguments
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	replace := func(token string) (string, error) {
		entry, known := s.entries[token]
		if destination == ExternalTool && !isPublic(tokenPattern.FindStringSubmatch(token)[1]) {
			return token, ErrExternalIdentity
		}
		if !known || s.values[token] == "" {
			return token, ErrUnknownPlaceholder
		}
		if destination == ExternalTool && entry.Plain == "" {
			return token, ErrExternalIdentity
		}
		return s.values[token], nil
	}
	prepared, err := prepareJSON(decoder, root, replace)
	if err != nil {
		return nil, err
	}
	out, err := json.Marshal(prepared)
	if err != nil {
		return nil, ErrInvalidToolArguments
	}
	return out, nil
}

func prepareJSON(decoder *json.Decoder, token json.Token, replace func(string) (string, error)) (any, error) {
	switch item := token.(type) {
	case string:
		return replaceTokens(item, replace)
	case json.Delim:
		if item == '[' {
			items := make([]any, 0)
			for decoder.More() {
				output, err := nextJSON(decoder, replace)
				if err != nil {
					return nil, err
				}
				items = append(items, output)
			}
			_, err := decoder.Token()
			return items, err
		}
		result := make(map[string]any)
		for decoder.More() {
			key, err := decoder.Token()
			rawKey, ok := key.(string)
			if err != nil || !ok {
				return nil, ErrInvalidToolArguments
			}
			name, err := replaceTokens(rawKey, replace)
			if err != nil {
				return nil, err
			}
			if _, duplicate := result[name]; duplicate {
				return nil, ErrInvalidToolArguments
			}
			output, err := nextJSON(decoder, replace)
			if err != nil {
				return nil, err
			}
			result[name] = output
		}
		_, err := decoder.Token()
		return result, err
	default:
		return token, nil
	}
}

func nextJSON(decoder *json.Decoder, replace func(string) (string, error)) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, ErrInvalidToolArguments
	}
	return prepareJSON(decoder, token, replace)
}
