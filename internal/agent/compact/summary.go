package compact

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

var summarySections = []struct {
	key      string
	headings string
}{
	{"goal", "## 目标"},
	{"requirements", "## 你提的要求"},
	{"completed", "## 进展\n\n### 已完成"},
	{"in_progress", "### 进行中"},
	{"blocked", "### 卡住"},
	{"decisions", "## 已定的事"},
	{"next_steps", "## 下一步"},
	{"continuation", "## 接着做需要的信息"},
}

var summarySchema = makeSummarySchema()

func makeSummarySchema() json.RawMessage {
	properties := make(map[string]map[string]string, len(summarySections))
	required := make([]string, 0, len(summarySections))
	for _, section := range summarySections {
		properties[section.key] = map[string]string{"type": "string", "description": section.headings}
		required = append(required, section.key)
	}
	// 这里只编码本文件的常量，所有值都能编码为 JSON。
	encoded, _ := json.Marshal(map[string]any{
		"type": "object", "properties": properties, "required": required, "additionalProperties": false,
	})
	return encoded
}

var compiledSummarySchema = sync.OnceValues(func() (*jsonschema.Schema, error) {
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(string(summarySchema)))
	if err != nil {
		return nil, err
	}
	const resource = "urn:cv:assistant-compact"
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	if err := compiler.AddResource(resource, doc); err != nil {
		return nil, err
	}
	return compiler.Compile(resource)
})

func renderSummary(schema *jsonschema.Schema, raw string) (string, error) {
	value, err := jsonschema.UnmarshalJSON(strings.NewReader(raw))
	if err != nil || schema.Validate(value) != nil {
		return "", errors.New("对话压缩结果不符合摘要结构")
	}
	fields := value.(map[string]any)
	var text strings.Builder
	for i, section := range summarySections {
		body := strings.TrimSpace(fields[section.key].(string))
		if strings.Contains(body, "<records>") || strings.Contains(body, "</records>") {
			return "", errors.New("对话压缩结果含有保留的记录编号标记")
		}
		if i > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString(section.headings)
		if body != "" {
			fmt.Fprintf(&text, "\n%s", body)
		}
	}
	return text.String(), nil
}
