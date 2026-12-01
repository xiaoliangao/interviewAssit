package page

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"

	"cv/internal/browser"
	"cv/internal/llm/redact"
)

type Step struct {
	Current int `json:"current"`
	Total   int `json:"total"`
}

type Node struct {
	Ref      ElemRef `json:"ref,omitempty"`
	Role     string  `json:"role"`
	Name     string  `json:"name,omitempty"`
	Required bool    `json:"required,omitempty"`
	Filled   *bool   `json:"filled,omitempty"`
	Disabled bool    `json:"disabled,omitempty"`
	Accept   string  `json:"accept,omitempty"`
	Options  *int    `json:"options,omitempty"`
	Children []*Node `json:"children,omitempty"`
	Step     *Step   `json:"step,omitempty"`
}

type Snapshot struct {
	Roots []*Node `json:"roots"`
}

var lastElement atomic.Int64

func (t *Tools) Snapshot(ctx context.Context, p browser.Page) (Snapshot, error) {
	mask := redact.MaskForLog
	if t.deps.Values != nil {
		values, err := t.values(ctx)
		if err != nil {
			return Snapshot{}, err
		}
		exact, err := literalValues(values)
		if err != nil {
			return Snapshot{}, err
		}
		logMask, err := redact.NewLogMasker(ctx, registryMap(values), redact.Options{})
		if err != nil {
			return Snapshot{}, err
		}
		mask = func(text string) string {
			if exact != nil {
				text = exact.ReplaceAllString(text, "[登记资料]")
			}
			return logMask(text)
		}
	}
	docs, err := frames(ctx, p)
	if err != nil {
		return Snapshot{}, err
	}
	snapshot := Snapshot{Roots: make([]*Node, 0, len(docs))}
	for i, frame := range docs {
		base := lastElement.Add(256) - 255
		var result struct {
			Step  *Step `json:"step"`
			Nodes []struct {
				Node
				Parent int `json:"parent"`
			} `json:"nodes"`
		}
		if err := t.run(ctx, p, frame, "snapshot", struct {
			Base int64 `json:"base"`
		}{base}, &result); err != nil {
			return Snapshot{}, err
		}
		if result.Step != nil && result.Step.Current > result.Step.Total {
			return Snapshot{}, browser.ErrScriptResult
		}
		role := "document"
		if i > 0 {
			role = "frame"
		}
		root := &Node{Role: role, Step: result.Step}
		nodes := make([]*Node, len(result.Nodes))
		for j, raw := range result.Nodes {
			if raw.Parent >= j || raw.Ref != ElemRef(fmt.Sprint("e", base+int64(j))) {
				return Snapshot{}, browser.ErrScriptResult
			}
			node := raw.Node
			node.Name = shorten(mask(node.Name), 160)
			nodes[j] = &node
			parent := root
			if raw.Parent >= 0 {
				parent = nodes[raw.Parent]
			}
			parent.Children = append(parent.Children, &node)
		}
		snapshot.Roots = append(snapshot.Roots, root)
	}
	return snapshot, nil
}

func shorten(text string, limit int) string {
	for position := range text {
		if limit == 0 {
			return text[:position]
		}
		limit--
	}
	return text
}

// Text 用固定边界和 JSON 引号标记网页里的名称，供外部内容通道使用。
func (s Snapshot) Text() string {
	var out strings.Builder
	out.WriteString("<external-page-data>\n")
	var write func(*Node, int)
	write = func(n *Node, depth int) {
		out.WriteString(strings.Repeat("  ", depth))
		out.WriteString("- " + n.Role)
		if n.Name != "" {
			name, _ := json.Marshal(n.Name)
			out.WriteByte(' ')
			out.Write(name)
		}
		if n.Ref != "" {
			fmt.Fprintf(&out, " [ref=%s]", n.Ref)
		}
		if n.Required {
			out.WriteString(" [必填]")
		}
		if n.Filled != nil {
			if *n.Filled {
				out.WriteString(" [已填]")
			} else {
				out.WriteString(" [未填]")
			}
		}
		if n.Disabled {
			out.WriteString(" [禁用]")
		}
		if n.Options != nil {
			fmt.Fprintf(&out, " [选项 %d]", *n.Options)
		}
		if n.Step != nil {
			fmt.Fprintf(&out, " [步骤 %d/%d]", n.Step.Current, n.Step.Total)
		}
		out.WriteByte('\n')
		for _, child := range n.Children {
			write(child, depth+1)
		}
	}
	for _, root := range s.Roots {
		write(root, 0)
	}
	out.WriteString("</external-page-data>")
	return out.String()
}

type registryMap map[string]string

func (m registryMap) Values(context.Context) (map[string]string, error) { return m, nil }

func literalValues(values map[string]string) (*regexp.Regexp, error) {
	unique := make(map[string]bool)
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			unique[value] = true
		}
	}
	terms := make([]string, 0, len(unique))
	for value := range unique {
		terms = append(terms, regexp.QuoteMeta(value))
	}
	if len(terms) == 0 {
		return nil, nil
	}
	sort.Slice(terms, func(i, j int) bool {
		if len(terms[i]) == len(terms[j]) {
			return terms[i] < terms[j]
		}
		return len(terms[i]) > len(terms[j])
	})
	// 同一段可能包含重叠的登记资料，先匹配长项。
	exact, err := regexp.Compile(strings.Join(terms, "|"))
	if err != nil {
		return nil, operationError{"无法构造登记资料脱敏规则", err}
	}
	return exact, nil
}
