package pagescripts

import (
	_ "embed"
	"encoding/base64"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

//go:embed upload-pdf.js
var UploadPDF string

type PDFInput struct {
	Selector string `json:"selector"`
	Name     string `json:"name"`
	Base64   string `json:"base64"`
}

func NewPDFInput(selector, name string, pdf []byte) (PDFInput, error) {
	if name != filepath.Base(name) || strings.ContainsAny(name, "/\\") ||
		!strings.EqualFold(filepath.Ext(name), ".pdf") || !strings.HasPrefix(string(pdf[:min(len(pdf), 5)]), "%PDF-") {
		return PDFInput{}, fmt.Errorf("上传输入需要 PDF 内容和文件名")
	}
	return PDFInput{Selector: selector, Name: name, Base64: base64.StdEncoding.EncodeToString(pdf)}, nil
}

//go:embed select-option.js
var SelectOption string

type SearchInput struct {
	Input     string `json:"input"`
	Options   string `json:"options"`
	Query     string `json:"query"`
	Exact     string `json:"exact"`
	TimeoutMS int64  `json:"timeoutMs"`
}

func NewSearchInput(input, options, query, exact string, timeout time.Duration) SearchInput {
	return SearchInput{Input: input, Options: options, Query: query, Exact: exact, TimeoutMS: timeout.Milliseconds()}
}
