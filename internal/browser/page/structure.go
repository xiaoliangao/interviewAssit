package page

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"cv/internal/browser"
)

type Requirement struct {
	Name     string `json:"name"`
	Selector string `json:"selector,omitempty"`
	Role     string `json:"role,omitempty"`
	Min      int    `json:"min"`
}

type Structure []Requirement

func (t *Tools) CheckStructure(ctx context.Context, p browser.Page, requirements Structure) error {
	_, err := t.CheckStructureWithOutline(ctx, p, requirements, nil)
	return err
}

// CheckStructureWithOutline 让字段诊断复用本次检查的大纲；类名只取调用方给出的布局类。
func (t *Tools) CheckStructureWithOutline(ctx context.Context, p browser.Page, requirements Structure, classes []string) (string, error) {
	if err := t.wait(ctx, p); err != nil {
		return "", err
	}
	if len(requirements) > 64 {
		return "", errors.New("一次最多核对 64 项页面结构")
	}
	for _, r := range requirements {
		if r.Min < 1 || strings.TrimSpace(r.Name) == "" || (r.Selector == "") == (r.Role == "") {
			return "", errors.New("结构条件需要名称、最低数量和单个选择器或角色")
		}
	}
	if len(requirements) == 0 {
		return "", nil
	}
	docs, err := frames(ctx, p)
	if err != nil {
		return "", err
	}
	counts := make([]int, len(requirements))
	var outline strings.Builder
	for _, frame := range docs {
		var result struct {
			Counts  []int `json:"counts"`
			Outline []struct {
				Tag   string `json:"tag"`
				Role  string `json:"role"`
				Class string `json:"class,omitempty"`
				Count int    `json:"count"`
				Depth int    `json:"depth"`
			} `json:"outline"`
		}
		if err := t.run(ctx, p, frame, "structure", struct {
			Rules   Structure `json:"rules"`
			Classes []string  `json:"classes,omitempty"`
		}{requirements, classes}, &result); err != nil {
			return "", err
		}
		if len(result.Counts) != len(counts) {
			return "", browser.ErrScriptResult
		}
		for i, count := range result.Counts {
			if count < 0 {
				return "", errors.New("页面结构选择器无效")
			}
			counts[i] += count
		}
		for _, node := range result.Outline {
			tag := node.Tag
			if node.Class != "" && slices.Contains(classes, node.Class) {
				tag += "." + node.Class
			}
			if node.Role != "" {
				tag += "/" + node.Role
			}
			line := fmt.Sprintf("%s%s x%d\n", strings.Repeat("  ", node.Depth), tag, node.Count)
			if outline.Len()+len(line) > 2048 {
				break
			}
			outline.WriteString(line)
		}
	}
	var missing []string
	for i, r := range requirements {
		if counts[i] < r.Min {
			missing = append(missing, r.Name)
		}
	}
	body := strings.TrimSpace(outline.String())
	if len(missing) > 0 {
		return body, &browser.StructureError{Platform: p.Platform(), Expected: strings.Join(missing, "、"), Outline: body}
	}
	return body, nil
}
