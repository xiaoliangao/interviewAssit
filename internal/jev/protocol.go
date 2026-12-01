package jev

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"

	"cv/internal/llm/redact"
)

type Question struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria,omitempty"`
}

type Request struct {
	Task      string
	TaskID    *int64
	TraceID   string
	Scope     redact.Scope
	State     any
	Questions map[string]Question
}

type Answer struct {
	Type          string             `json:"type"`
	Choice        string             `json:"choice"`
	Confidence    float64            `json:"confidence"`
	Probabilities map[string]float64 `json:"probabilities"`
	Noul          *float64           `json:"noul"`
}

type Usage struct {
	InputTokens  int64 `json:"input_tokens"`
	OutputTokens int64 `json:"output_tokens"`
}

type Answers struct {
	Model        string            `json:"model"`
	Answers      map[string]Answer `json:"answers"`
	Usage        *Usage            `json:"usage"`
	CostMicroCNY int64             `json:"-"`
}

// Best 按每项概率选，服务端的 choice 和 confidence 不参与阈值判断。
func (a Answer) Best() (string, float64, bool) {
	if a.Type != "choice" || len(a.Probabilities) == 0 {
		return "", 0, false
	}
	var best string
	var probability float64
	for _, option := range slices.Sorted(maps.Keys(a.Probabilities)) {
		if p := a.Probabilities[option]; best == "" || p > probability {
			best, probability = option, p
		}
	}
	return best, probability, true
}

func (a Answer) Pick(threshold float64) (string, float64, bool) {
	option, p, ok := a.Best()
	return option, p, ok && p >= threshold
}

var identifier = regexp.MustCompile(`^[A-Za-z0-9_.:\[\]-]{1,128}$`)

type masker interface {
	Mask(context.Context, string) (string, error)
}

func maskedRequest(ctx context.Context, session masker, model string, request Request) ([]byte, error) {
	raw, err := json.Marshal(request.State)
	if err != nil || len(raw) == 0 || raw[0] != '"' && raw[0] != '{' || len(raw) > maxBody {
		return nil, errors.New("Jev 状态须为 JSON 字符串或对象")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var state any
	if err := decoder.Decode(&state); err != nil {
		return nil, err
	}
	state, err = maskState(ctx, session, state)
	if err != nil {
		return nil, err
	}
	if len(request.Questions) == 0 {
		return nil, errors.New("Jev 请求缺少问题")
	}
	questions := make(map[string]Question, len(request.Questions))
	for _, name := range slices.Sorted(maps.Keys(request.Questions)) {
		q := request.Questions[name]
		if !identifier.MatchString(name) || q.Instructions == "" {
			return nil, errors.New("Jev 问题名或说明无效")
		}
		switch q.Type {
		case "choice":
			if len(q.Criteria) < 1 || len(q.Criteria) > 255 {
				return nil, errors.New("Jev 选择题须有 1 到 255 个选项")
			}
		case "noul":
			if len(q.Criteria) != 0 && (len(q.Criteria) != 2 || q.Criteria["true"] == "" || q.Criteria["false"] == "") {
				return nil, errors.New("Jev 判断题的自定义说明须含 true 和 false")
			}
		default:
			return nil, errors.New("Jev 题型无效")
		}
		q.Instructions, err = session.Mask(ctx, q.Instructions)
		if err != nil {
			return nil, err
		}
		criteria := make(map[string]string, len(q.Criteria))
		for _, option := range slices.Sorted(maps.Keys(q.Criteria)) {
			if !identifier.MatchString(option) {
				return nil, errors.New("Jev 选项名无效")
			}
			criteria[option], err = session.Mask(ctx, q.Criteria[option])
			if err != nil {
				return nil, err
			}
		}
		q.Criteria = criteria
		questions[name] = q
	}
	payload, err := json.Marshal(struct {
		Model     string              `json:"model"`
		State     any                 `json:"state"`
		Questions map[string]Question `json:"questions"`
	}{model, state, questions})
	if len(payload) > maxBody {
		return nil, errors.New("Jev 请求超过 32 MiB")
	}
	return payload, err
}

func maskState(ctx context.Context, session masker, value any) (any, error) {
	switch value := value.(type) {
	case string:
		return session.Mask(ctx, value)
	case []any:
		for i, item := range value {
			masked, err := maskState(ctx, session, item)
			if err != nil {
				return nil, err
			}
			value[i] = masked
		}
	case map[string]any:
		out := make(map[string]any, len(value))
		for _, key := range slices.Sorted(maps.Keys(value)) {
			name, err := session.Mask(ctx, key)
			if err != nil {
				return nil, err
			}
			masked, err := maskState(ctx, session, value[key])
			if err != nil {
				return nil, err
			}
			if _, duplicate := out[name]; duplicate {
				return nil, errors.New("Jev 状态的键脱敏后重复")
			}
			out[name] = masked
		}
		return out, nil
	}
	return value, nil
}

func parseAnswers(body []byte, model string, questions map[string]Question) (Answers, error) {
	var out Answers
	if json.Unmarshal(body, &out) != nil {
		return Answers{}, errors.New("Jev 响应格式无效")
	}
	if out.Usage == nil || out.Usage.InputTokens < 0 || out.Usage.OutputTokens < 0 {
		out.Usage = nil
		return out, errors.New("Jev 响应用量无效")
	}
	if out.Model != model || len(out.Answers) != len(questions) {
		return out, errors.New("Jev 响应的型号或题目数量不符")
	}
	for name, q := range questions {
		a := out.Answers[name]
		if a.Type != q.Type {
			return out, errors.New("Jev 响应题型不符")
		}
		if q.Type == "noul" {
			if a.Noul == nil || *a.Noul < 0 || *a.Noul > 1 {
				return out, errors.New("Jev 判断概率无效")
			}
			continue
		}
		if _, known := q.Criteria[a.Choice]; !known || len(a.Probabilities) != len(q.Criteria) {
			return out, errors.New("Jev 响应的选项不符")
		}
		for option := range q.Criteria {
			if p, exists := a.Probabilities[option]; !exists || p < 0 || p > 1 {
				return out, errors.New("Jev 选择概率无效")
			}
		}
	}
	return out, nil
}

var _ masker = (*redact.Session)(nil)
