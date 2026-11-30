package intake

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/profile"
	"cv/internal/resume"
)

func (s *Service) ImportFile(ctx context.Context, path string) (Import, error) {
	title := filepath.Base(path)
	ext := strings.ToLower(filepath.Ext(title))
	switch ext {
	case ".pdf", ".docx", ".txt", ".md":
	default:
		return Import{}, errors.New("只支持 PDF、DOCX、TXT 和 Markdown 文件")
	}
	data, err := readFile(path)
	if err != nil {
		return Import{}, err
	}
	if err := ctx.Err(); err != nil {
		return Import{}, err
	}
	kind := "other"
	var text string
	switch ext {
	case ".pdf":
		kind = "resume"
		if s.deps.ReadPDF == nil {
			return Import{}, errors.New("PDF 读取功能不可用")
		}
		pdf, readErr := s.deps.ReadPDF(ctx, data)
		if readErr != nil {
			return Import{}, errors.New("无法读取 PDF 文件")
		}
		text, err = pdfText(pdf)
	case ".docx":
		text, err = docxText(data)
	default:
		text = string(data)
	}
	if err != nil {
		return Import{}, err
	}
	text, err = checkText(text)
	if err != nil {
		return Import{}, err
	}
	attachmentID, err := s.saveAttachment(ctx, title, kind, data)
	if err != nil {
		return Import{}, err
	}
	return s.createSource(ctx, profile.FromResume, title, text, attachmentID)
}

func (s *Service) saveAttachment(ctx context.Context, title, kind string, data []byte) (int64, error) {
	if s.deps.SaveAttachment == nil {
		return 0, errors.New("附件库不可用")
	}
	// 归档与抽出的文字必须来自同一份字节，即使用户同时编辑了原文件。
	dir, err := os.MkdirTemp(s.deps.DB.Layout.Imports, ".attachment-")
	if err != nil {
		return 0, errors.New("无法准备原文件")
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, title)
	if err := os.WriteFile(path, data, 0600); err != nil {
		return 0, errors.New("无法准备原文件")
	}
	id, err := s.deps.SaveAttachment(ctx, path, kind, title)
	if err != nil || id <= 0 {
		return 0, errors.New("无法归档原文件")
	}
	return id, nil
}

func readFile(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("请选择可读取的普通文件")
	}
	errFileSize := errors.New("文件不能超过 20 MB")
	if info.Size() > maxFile {
		return nil, errFileSize
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, errors.New("无法读取文件")
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxFile+1))
	if err != nil {
		return nil, errors.New("无法读取文件")
	}
	if len(data) > maxFile {
		return nil, errFileSize
	}
	return data, nil
}

func validateText(text string) (string, error) {
	if !utf8.ValidString(text) {
		return "", errors.New("文件文字必须使用 UTF-8 编码")
	}
	if len(text) > maxText*utf8.UTFMax || utf8.RuneCountInString(text) > maxText {
		return "", errTooLong
	}
	if strings.TrimSpace(text) == "" {
		return "", errors.New("请提供可读取的文字")
	}
	return text, nil
}

func pdfText(pdf resume.PDFReadback) (string, error) {
	var text strings.Builder
	for _, page := range pdf.Pages {
		if text.Len() != 0 {
			text.WriteString("\n\n")
		}
		if len(page.TextRuns) == 0 {
			text.WriteString(page.Text)
			continue
		}
		runs := slices.Clone(page.TextRuns)
		slices.SortStableFunc(runs, func(a, b resume.PDFTextRun) int {
			switch {
			case a.Y < b.Y:
				return -1
			case a.Y > b.Y:
				return 1
			}
			return 0
		})
		var lineStart int
		for lineStart < len(runs) {
			lineEnd := lineStart + 1
			for lineEnd < len(runs) && math.Abs(runs[lineStart].Y-runs[lineEnd].Y) <= 2 {
				lineEnd++
			}
			line := runs[lineStart:lineEnd]
			slices.SortStableFunc(line, func(a, b resume.PDFTextRun) int {
				switch {
				case a.X < b.X:
					return -1
				case a.X > b.X:
					return 1
				}
				return 0
			})
			var previous resume.PDFTextRun
			for i, run := range line {
				if i > 0 && run.X-previous.X-previous.Width > 1 {
					text.WriteByte(' ')
				}
				text.WriteString(run.Text)
				previous = run
			}
			lineStart = lineEnd
			if lineEnd < len(runs) {
				text.WriteByte('\n')
			}
		}
	}
	if !strings.ContainsFunc(text.String(), func(r rune) bool {
		return !unicode.IsSpace(r) && !unicode.IsControl(r) && r != utf8.RuneError
	}) {
		return "", errors.New("这份 PDF 没有可读的文字，请改用贴文字")
	}
	return text.String(), nil
}

func docxText(data []byte) (string, error) {
	badFile := errors.New("无法读取 DOCX 正文")
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", badFile
	}
	for _, entry := range z.File {
		if entry.Name != "word/document.xml" {
			continue
		}
		if entry.UncompressedSize64 > maxFile {
			return "", errors.New("DOCX 正文解压后不能超过 20 MB")
		}
		body, err := entry.Open()
		if err != nil {
			return "", badFile
		}
		defer body.Close()
		limited := &io.LimitedReader{R: body, N: maxFile + 1}
		text, err := wordText(xml.NewDecoder(limited))
		if limited.N == 0 {
			return "", errors.New("DOCX 正文解压后不能超过 20 MB")
		}
		if errors.Is(err, errTooLong) {
			return "", err
		}
		if err != nil {
			return "", badFile
		}
		return text, nil
	}
	return "", badFile
}

func wordText(decoder *xml.Decoder) (string, error) {
	const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
	const strictWordNS = "http://purl.oclc.org/ooxml/wordprocessingml/main"
	var text []byte
	var inText, inBody bool
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return strings.TrimRight(string(text), "\t\n"), nil
		}
		if err != nil {
			return "", err
		}
		switch token := token.(type) {
		case xml.StartElement:
			if token.Name.Space != wordNS && token.Name.Space != strictWordNS {
				continue
			}
			switch token.Name.Local {
			case "body":
				inBody = true
			case "t":
				inText = inBody
			case "tab":
				if inBody {
					text = append(text, '\t')
				}
			case "br", "cr":
				if inBody {
					text = append(text, '\n')
				}
			}
		case xml.EndElement:
			if token.Name.Space != wordNS && token.Name.Space != strictWordNS {
				continue
			}
			switch token.Name.Local {
			case "body":
				inBody = false
			case "t":
				inText = false
			case "p", "tc", "tr":
				if !inBody {
					continue
				}
				switch token.Name.Local {
				case "p":
					text = append(text, '\n')
				case "tc":
					text = replaceLastSeparator(text, '\n', '\t')
				case "tr":
					text = replaceLastSeparator(text, '\t', '\n')
				}
			}
		case xml.CharData:
			if inText {
				text = append(text, token...)
			}
		}
		if len(text) > maxText*utf8.UTFMax {
			return "", errTooLong
		}
	}
}

func replaceLastSeparator(text []byte, old, next byte) []byte {
	if len(text) == 0 || text[len(text)-1] != old {
		return append(text, next)
	}
	text[len(text)-1] = next
	return text
}
