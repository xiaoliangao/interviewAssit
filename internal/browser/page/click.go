package page

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode"

	"cv/internal/browser"
	"cv/internal/outward"

	"golang.org/x/text/unicode/norm"
)

type clickFeatures struct {
	Text        string `json:"text"`
	Label       string `json:"label"`
	Aria        string `json:"aria"`
	Title       string `json:"title"`
	Value       string `json:"value"`
	Type        string `json:"type"`
	Role        string `json:"role"`
	Form        bool   `json:"form"`
	HasNext     bool   `json:"hasNext"`
	IconOnly    bool   `json:"iconOnly"`
	LastButton  bool   `json:"lastButton"`
	FinalStep   bool   `json:"finalStep"`
	SolePrimary bool   `json:"solePrimary"`
	UnsafeLink  bool   `json:"unsafeLink"`
	Overlong    bool   `json:"overlong"`
}

var safeSubmitLabels = map[string]bool{
	"下一步": true, "上一步": true, "返回上一步": true, "保存": true, "保存草稿": true,
	"添加": true, "上传": true, "搜索": true, "登录": true,
	"next": true, "nextstep": true, "back": true, "previous": true, "previousstep": true,
	"save": true, "savedraft": true, "add": true, "upload": true, "search": true,
	"login": true, "signin": true,
}

var (
	submitChinese = regexp.MustCompile(`提交|投递|申请|发送|寄出|打招呼|发简历|确定|确认|完成`)
	submitEnglish = regexp.MustCompile(`\b(?:submit(?:ted|ting)?|resubmit|apply(?:ing)?|send(?:ing)?|confirm(?:ation)?|finish(?:ed)?|finali[sz]e|done|complete)\b`)
	joinedSubmit  = regexp.MustCompile(`^(?:submit|resubmit|apply|send|confirm|finish|finali[sz]e|complete)(?:application|job|resume|candidacy|now|form|message|cv|submit|apply|send|finish|yourapplication|andapply|andsend|andsubmit)$`)
	camelWords    = regexp.MustCompile(`([a-z])([A-Z])`)
)

func clickLabel(text string) (words, joined string) {
	text = camelWords.ReplaceAllString(norm.NFKC.String(text), "${1} ${2}")
	text = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) {
			return -1
		}
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return ' '
		}
		return unicode.ToLower(r)
	}, text)
	parts := strings.Fields(text)
	return strings.Join(parts, " "), strings.Join(parts, "")
}

func isSubmission(f clickFeatures) bool {
	if f.Overlong || f.UnsafeLink || f.Type == "image" || f.Type == "reset" ||
		f.Form && f.IconOnly && f.LastButton || f.FinalStep && f.SolePrimary {
		return true
	}
	safe := false
	for _, text := range []string{f.Text, f.Label, f.Aria, f.Title, f.Value} {
		words, joined := clickLabel(text)
		if submitChinese.MatchString(joined) || submitEnglish.MatchString(words) || joinedSubmit.MatchString(joined) {
			return true
		}
		if joined != "" && safeSubmitLabels[joined] {
			safe = true
		} else if joined != "" && (f.Type == "submit" || f.Form && f.Role == "button" && f.LastButton && !f.HasNext) {
			// 颜色、图标或另一个安全标签不能替含义不明的按钮背书。
			return true
		}
	}
	if f.Type == "submit" || (f.Form && f.Role == "button" && f.LastButton && !f.HasNext) {
		return !safe
	}
	return false
}

func (t *Tools) Click(ctx context.Context, p browser.Page, ref ElemRef) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	if err := t.detect(ctx, p); err != nil {
		return err
	}
	if err := t.click(ctx, p, ref, false); errors.Is(err, browser.ErrSubmitBlocked) {
		return err
	} else {
		return t.afterChange(ctx, p, err)
	}
}

// Submit 由 Ledger.Run 的 Act 调用，失败时只把脚本已确认的未点击映射成 ErrNotClicked。
func (t *Tools) Submit(ctx context.Context, p browser.Page, ref ElemRef, action outward.Action) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	if action.State != outward.Intended || action.TaskID == 0 {
		return outward.ErrNotRunnable
	}
	if err := t.detect(ctx, p); err != nil {
		return err
	}
	return t.click(ctx, p, ref, true)
}

func (t *Tools) click(ctx context.Context, p browser.Page, ref ElemRef, submit bool) error {
	frame, inspection, err := t.inspect(ctx, p, ref, true)
	if err != nil {
		return err
	}
	if !inspection.Exists || inspection.Features == nil {
		return notClicked("页面元素不存在或不可操作")
	}
	if isSubmission(*inspection.Features) && !submit {
		return browser.ErrSubmitBlocked
	}
	input := struct {
		Ref      ElemRef       `json:"ref"`
		Expected clickFeatures `json:"expected"`
		Submit   bool          `json:"submit"`
	}{ref, *inspection.Features, submit}
	var status string
	if err := t.run(ctx, p, frame, "click", input, &status); err != nil {
		return err
	}
	if status == "clicked" {
		return nil
	}
	return notClicked("页面元素已变化或不可操作")
}
