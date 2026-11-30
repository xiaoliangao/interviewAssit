package host

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/mail"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"cv/internal/browser"
	"cv/internal/clipboard"
	"cv/internal/store/sqlitegen"
	"cv/pagescripts"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

type CopyField struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Group   string `json:"group"`
	Display string `json:"display"`
}

type CopyFile struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
	Size  int64  `json:"size"`
}

type FileDragSlot struct {
	ID   int64 `json:"id"`
	Rect Rect  `json:"rect"`
}

type fileDrag struct {
	id   int64
	rect Rect
	data transfer.Data
}

var errNoRegistry = errors.New("登记库未初始化")
var errNoAttachments = errors.New("附件库未初始化")
var errPDF = errors.New("简历 PDF 文件不可用")
var errNoFileInput = errors.New("当前网页没有明确可用的 PDF 上传框")

// fieldOrder 是复制面板里的排列顺序，也给出每个字段的名称。
var fieldOrder = []struct{ key, label string }{
	{"name", "姓名"}, {"name_pinyin", "姓名拼音"}, {"phone", "手机"}, {"mobile", "手机"}, {"email", "邮箱"},
	{"gender", "性别"}, {"birth_date", "出生日期"}, {"nationality", "国籍"}, {"id_number", "证件号码"}, {"id_card", "证件号码"},
	{"city", "城市"}, {"address", "联系地址"}, {"wechat", "微信号"}, {"github", "GitHub"}, {"website", "个人网站"}, {"linkedin", "LinkedIn"},
	{"school", "学校"}, {"degree", "学历"}, {"major", "专业"}, {"gpa", "绩点"}, {"graduation_date", "毕业时间"},
	{"company", "公司"}, {"department", "部门"}, {"position", "职位"}, {"title", "标题"},
	{"start_date", "开始日期"}, {"start", "开始日期"}, {"end_date", "结束日期"}, {"end", "结束日期"}, {"description", "描述"},
}

// plainFields 是面板上直接显示原文的字段（学校、专业、经历这类）；身份和联系方式、没见过的字段一律打码。
var plainFields = map[string]bool{
	"gender": true, "nationality": true, "city": true,
	"school": true, "degree": true, "major": true, "gpa": true, "graduation_date": true,
	"company": true, "department": true, "position": true, "title": true,
	"start_date": true, "start": true, "end_date": true, "end": true, "description": true,
}

var groupOrder = map[string]int{"profile": 0, "edu": 1, "work": 2, "project": 3}

func (h *Host) CopyFields(ctx context.Context) ([]CopyField, error) {
	if h.deps.Registry == nil {
		return nil, errNoRegistry
	}
	values, err := h.deps.Registry.Values(ctx)
	if err != nil {
		return nil, errors.New("无法读取登记字段")
	}
	return groupAndOrder(values), nil
}

// groupAndOrder 按「个人信息、教育、工作经历、项目」分组，组内按 fieldOrder 排，值按字段打码。
func groupAndOrder(values map[string]string) []CopyField {
	rank := make(map[string]int, len(fieldOrder))
	labels := make(map[string]string, len(fieldOrder))
	for i, f := range fieldOrder {
		rank[f.key], labels[f.key] = i, f.label
	}
	type sortable struct {
		CopyField
		group, index, field int
	}
	rows := make([]sortable, 0, len(values))
	for key, text := range values {
		if strings.TrimSpace(text) == "" {
			continue
		}
		field := key
		kind, index := "profile", 0
		if prefix, _, nested := strings.Cut(key, "."); nested {
			field = key[strings.LastIndexByte(key, '.')+1:]
			name, number, _ := strings.Cut(strings.TrimSuffix(prefix, "]"), "[")
			if number == "" {
				// edu.0.school 这种写法
				if rest := strings.TrimPrefix(key, prefix+"."); strings.Contains(rest, ".") {
					number, _, _ = strings.Cut(rest, ".")
				}
			}
			index, _ = strconv.Atoi(number)
			switch name {
			case "profile":
				kind = "profile"
			case "edu", "education":
				kind = "edu"
			case "work", "internship", "experience":
				kind = "work"
			case "project", "projects":
				kind = "project"
			default:
				kind = "other"
			}
		}
		group := map[string]string{"profile": "个人信息", "edu": "教育", "work": "工作经历", "project": "项目", "other": "其他"}[kind]
		if index > 0 {
			group += " " + strconv.Itoa(index+1)
		}
		label := labels[field]
		if label == "" {
			label = "登记字段"
		}
		order, ok := rank[field]
		if !ok {
			order = len(fieldOrder)
		}
		g, ok := groupOrder[kind]
		if !ok {
			g = len(groupOrder)
		}
		rows = append(rows, sortable{CopyField{Key: key, Label: label, Group: group, Display: mask(field, text)}, g, index, order})
	}
	sort.Slice(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.group != b.group {
			return a.group < b.group
		}
		if a.index != b.index {
			return a.index < b.index
		}
		if a.field != b.field {
			return a.field < b.field
		}
		return a.Key < b.Key
	})
	fields := make([]CopyField, len(rows))
	for i, row := range rows {
		fields[i] = row.CopyField
	}
	return fields
}

func mask(field, text string) string {
	if plainFields[field] {
		return text
	}
	switch field {
	case "name", "name_pinyin":
		return "•••"
	case "phone", "mobile":
		digits := strings.NewReplacer(" ", "", "-", "", "(", "", ")", "").Replace(text)
		if len(digits) == 14 {
			digits = strings.TrimPrefix(digits, "+86")
		} else if len(digits) == 13 {
			digits = strings.TrimPrefix(digits, "86")
		}
		if len(digits) == 11 && digits[0] == '1' && strings.Trim(digits, "0123456789") == "" {
			return digits[:3] + " **** " + digits[7:]
		}
	case "email":
		address, err := mail.ParseAddress(text)
		if err == nil && address.Address == text {
			if at := strings.LastIndexByte(text, '@'); at > 0 {
				return "****" + text[at:]
			}
		}
	}
	return strings.Repeat("•", utf8.RuneCountInString(text))
}

func (h *Host) Copy(ctx context.Context, key string) error {
	if h.deps.Registry == nil {
		return errNoRegistry
	}
	values, err := h.deps.Registry.Values(ctx)
	if err != nil {
		return errors.New("无法读取登记字段")
	}
	text := values[key]
	if strings.TrimSpace(text) == "" {
		return errors.New("没有可复制的登记字段")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return clipboard.CopySecret(text)
}

func (h *Host) CopyFiles(ctx context.Context) ([]CopyFile, error) {
	if h.deps.DB == nil {
		return nil, errNoAttachments
	}
	files := make([]CopyFile, 0)
	err := h.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).ListBrowserPDFs(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			files = append(files, CopyFile{ID: row.ID, Title: row.Title, Size: row.Size})
		}
		return nil
	})
	if err != nil {
		return nil, errors.New("无法读取简历附件")
	}
	return files, nil
}

func (h *Host) openPDF(ctx context.Context, id int64) (*os.File, string, error) {
	if h.deps.DB == nil {
		return nil, "", errNoAttachments
	}
	var path string
	err := h.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		path, err = sqlitegen.New(tx).GetBrowserPDF(ctx, id)
		return err
	})
	if err != nil {
		return nil, "", errPDF
	}
	base := h.deps.DB.Layout.Attachments
	if filepath.IsAbs(path) {
		path, err = filepath.Rel(base, path)
		if err != nil {
			return nil, "", errPDF
		}
	} else {
		path = strings.TrimPrefix(path, filepath.Base(base)+string(filepath.Separator))
	}
	if !filepath.IsLocal(path) {
		return nil, "", errPDF
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, "", errPDF
	}
	defer root.Close()
	file, err := root.Open(path)
	if err != nil {
		return nil, "", errPDF
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, "", errPDF
	}
	var signature [5]byte
	if _, err := file.ReadAt(signature[:], 0); err != nil || string(signature[:]) != "%PDF-" {
		file.Close()
		return nil, "", errPDF
	}
	return file, filepath.Join(base, path), nil
}

// SetFileDragSlots 接收专用拖拽手柄的位置，文件 URL 留在 Go 原生层。
func (h *Host) SetFileDragSlots(ctx context.Context, slots []FileDragSlot) error {
	dragSlots := make([]fileDrag, 0, len(slots))
	seen := make(map[int64]bool)
	for _, slot := range slots {
		if !slot.Rect.valid() || seen[slot.ID] {
			return errors.New("附件拖拽区域无效")
		}
		seen[slot.ID] = true
		if !slot.Rect.visible() {
			continue
		}
		file, path, err := h.openPDF(ctx, slot.ID)
		if err != nil {
			return err
		}
		file.Close()
		data, err := transfer.FileData(path)
		if err != nil {
			return errPDF
		}
		dragSlots = append(dragSlots, fileDrag{id: slot.ID, rect: slot.Rect, data: data})
	}
	err := errNoWindow
	mygo.RunOnMain(func() {
		if h.win != nil {
			h.dragSlots = dragSlots
			h.win.Invalidate()
			err = nil
		}
	})
	return err
}

const fileInputSelector = "input[type=file]:not(:disabled)"

func (h *Host) UploadToActive(ctx context.Context, attachmentID int64) error {
	page := h.ActivePage()
	if page == nil {
		return errors.New("请先打开要上传简历的网页")
	}
	address := page.URL()
	file, name, err := h.openPDF(ctx, attachmentID)
	if err != nil {
		return err
	}
	defer file.Close()

	frames, err := page.Frames(ctx)
	if err != nil {
		return err
	}
	var target struct {
		frame browser.FrameRef
		token string
	}
	for _, frame := range frames {
		raw, err := page.Eval(ctx, frame.Ref, `
			const fields = document.querySelectorAll(input);
			if (fields.length !== 1) return {count: fields.length};
			const accept = fields[0].accept.toLowerCase().split(",").map(value => value.trim()).filter(Boolean);
			if (accept.length && !accept.some(value => [".pdf", "application/pdf", "application/*", "*/*"].includes(value))) {
				return {count: 0};
			}
			return {count: 1, token: globalThis.__cvFrameToken};
		`, fileInputSelector)
		if err != nil {
			return fmt.Errorf("定位 PDF 上传框：%w", err)
		}
		var candidate struct {
			Count int
			Token string
		}
		if err := json.Unmarshal(raw, &candidate); err != nil {
			return browser.ErrScriptResult
		}
		if candidate.Count > 1 || (candidate.Token != "" && target.token != "") {
			return errNoFileInput
		}
		if candidate.Token != "" {
			target.frame, target.token = frame.Ref, candidate.Token
		}
	}
	if target.token == "" {
		return errNoFileInput
	}
	pdf, err := io.ReadAll(file)
	if err != nil {
		return errPDF
	}
	data, err := pagescripts.NewPDFInput(fileInputSelector, filepath.Base(name), pdf)
	if err != nil {
		return errPDF
	}
	if h.ActivePage() != page || page.URL() != address {
		return errors.New("当前网页已切换，请重新选择附件")
	}
	raw, err := page.Eval(ctx, target.frame, `
		if (globalThis.__cvFrameToken !== data.token || document.querySelectorAll(data.selector).length !== 1) {
			return null;
		}
		`+pagescripts.UploadPDF, struct {
		pagescripts.PDFInput
		Token string `json:"token"`
	}{data, target.token})
	if err != nil {
		return fmt.Errorf("UploadPDF：%w", err)
	}
	var uploaded struct {
		Name string
		Size int
	}
	if err := json.Unmarshal(raw, &uploaded); err != nil || uploaded.Name != data.Name || uploaded.Size != len(pdf) {
		return browser.ErrScriptResult
	}
	return nil
}
