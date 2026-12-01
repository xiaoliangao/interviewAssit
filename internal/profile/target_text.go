package profile

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

var jobTypeLabels = map[JobType]string{Campus: "校招", Intern: "实习", Social: "社招"}

// TargetCardText 按卡片内容生成目标卡片的标题和摘要（12-01 加）：卡片上显示的就是同意后要写入的，
// 不用模型自己写的说法，免得两者对不上。内容解不开时 ok 为 false，交给校验报错。
func TargetCardText(kind string, payload json.RawMessage) (title, summary string, ok bool) {
	var card struct {
		Name    string         `json:"name"`
		JobType JobType        `json:"job_type"`
		Prefs   map[string]any `json:"prefs"`
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.UseNumber()
	if decoder.Decode(&card) != nil {
		return "", "", false
	}
	prefs := prefsText(card.Prefs)
	switch kind {
	case CardCreateTarget:
		label, known := jobTypeLabels[card.JobType]
		name := strings.TrimSpace(card.Name)
		if !known || name == "" {
			return "", "", false
		}
		return "新建求职方向", strings.Join(append([]string{name, label}, prefs...), " · "), true
	case CardTarget:
		if len(prefs) == 0 {
			return "", "", false
		}
		return "修改求职目标", strings.Join(prefs, "；"), true
	}
	return "", "", false
}

// prefsText 按目标页上的顺序写出每个字段，如「城市 上海、杭州」「期望日薪 200–300 元/天」
func prefsText(prefs map[string]any) []string {
	var out []string
	for _, field := range PrefFields {
		value, ok := prefs[field.Key]
		if !ok {
			continue
		}
		out = append(out, field.Label+" "+prefValueText(field, value))
	}
	return out
}

func prefValueText(field PrefField, value any) string {
	unit := ""
	if field.Unit != "" {
		unit = " " + field.Unit
	}
	switch v := value.(type) {
	case []any:
		parts := make([]string, 0, len(v))
		for _, item := range v {
			parts = append(parts, fmt.Sprint(item))
		}
		return strings.Join(parts, "、")
	case map[string]any:
		low, high := fmt.Sprint(v["min"]), fmt.Sprint(v["max"])
		if low == high {
			return low + unit
		}
		return low + "–" + high + unit
	case bool:
		if v {
			return "是"
		}
		return "否"
	}
	return fmt.Sprint(value) + unit
}
