package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

var errDuplicateKey = errors.New("JSON 对象包含重复字段")

func transformJSON(data []byte, convert func(string) (string, error)) (json.RawMessage, error) {
	if !json.Valid(data) {
		return nil, fmt.Errorf("内容须为有效 JSON")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	value, err := transformValue(decoder, convert)
	if err != nil {
		return nil, err
	}
	return json.Marshal(value)
}

func transformValue(decoder *json.Decoder, convert func(string) (string, error)) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	switch token {
	case json.Delim('{'):
		object := make(map[string]any)
		for decoder.More() {
			key, err := decoder.Token()
			if err != nil {
				return nil, err
			}
			name, err := convert(key.(string))
			if err != nil {
				return nil, err
			}
			if _, exists := object[name]; exists {
				return nil, errDuplicateKey
			}
			value, err := transformValue(decoder, convert)
			if err != nil {
				return nil, err
			}
			object[name] = value
		}
		_, err := decoder.Token()
		return object, err
	case json.Delim('['):
		array := []any{}
		for decoder.More() {
			value, err := transformValue(decoder, convert)
			if err != nil {
				return nil, err
			}
			array = append(array, value)
		}
		_, err := decoder.Token()
		return array, err
	}
	if text, ok := token.(string); ok {
		return convert(text)
	}
	return token, nil
}
