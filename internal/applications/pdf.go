package applications

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"cv/internal/intake"
	"cv/internal/profile"
	"cv/internal/resume"

	"golang.org/x/text/unicode/norm"
)

type PDFLine struct {
	Number      int      `json:"number"`
	Text        string   `json:"text"`
	ClaimCodes  []string `json:"claim_codes"`
	NeedsReview bool     `json:"needs_review"`
}

type PDFReview struct {
	ImportID     int64     `json:"import_id"`
	AttachmentID int64     `json:"attachment_id"`
	NeedsReview  bool      `json:"needs_review"`
	Lines        []PDFLine `json:"lines"`
	RedactedText string    `json:"-"`
}

func (s *Service) ReviewPDF(ctx context.Context, path string) (*PDFReview, error) {
	return s.reviewPDF(ctx, ResumeChoice{PDFPath: path})
}

func (s *Service) reviewPDF(ctx context.Context, choice ResumeChoice) (*PDFReview, error) {
	if s.deps.Intake == nil || s.deps.Profile == nil {
		return nil, errors.New("简历导入服务不可用")
	}
	if choice.PDFImportID == 0 {
		if !strings.EqualFold(filepath.Ext(choice.PDFPath), ".pdf") {
			return nil, errors.New("请选择 PDF 文件")
		}
		record, err := s.deps.Intake.ImportFile(ctx, choice.PDFPath)
		if err != nil {
			return nil, err
		}
		choice.PDFImportID = record.ID
	}
	record, err := s.deps.Intake.Get(ctx, choice.PDFImportID)
	if err != nil {
		return nil, err
	}
	if record.Kind != profile.FromResume || record.AttachmentID <= 0 ||
		!strings.EqualFold(filepath.Ext(record.Title), ".pdf") || strings.TrimSpace(record.Text) == "" {
		return nil, errors.New("这不是可读取的 PDF 简历")
	}
	if s.deps.Caller == nil {
		return nil, errors.New("文字脱敏服务不可用")
	}
	session, err := s.deps.Caller.Session(ctx, privateScope())
	if err != nil {
		return nil, err
	}
	experiences, err := s.deps.Profile.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	var rawLines, maskedLines []string
	maskedHeader := resumeHeader(record.Text)
	rawLines = strings.Split(record.Text, "\n")
	for line := range strings.SplitSeq(maskedHeader, "\n") {
		masked, err := session.Mask(ctx, line)
		if err != nil {
			return nil, err
		}
		maskedLines = append(maskedLines, masked)
	}
	lines, needsReview := alignPDF(rawLines, maskedLines, experiences)
	return &PDFReview{
		ImportID: record.ID, AttachmentID: record.AttachmentID, NeedsReview: needsReview,
		Lines: lines, RedactedText: strings.Join(maskedLines, "\n"),
	}, nil
}

func (s *Service) attachmentPDF(ctx context.Context, id int64) ([]byte, error) {
	path, err := s.deps.Profile.AttachmentPath(ctx, id)
	if err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, errors.New("无法读取已归档的 PDF")
	}
	defer file.Close()
	const maxPDF = 20 << 20
	pdf, err := io.ReadAll(io.LimitReader(file, maxPDF+1))
	if err != nil || len(pdf) > maxPDF || !strings.HasPrefix(string(pdf[:min(len(pdf), 8)]), "%PDF-") {
		return nil, errors.New("已归档的简历不是有效的 PDF")
	}
	return pdf, nil
}

func pdfPageText(pdf resume.PDFReadback) string {
	pages := make([]string, 0, len(pdf.Pages))
	for _, page := range pdf.Pages {
		pages = append(pages, intake.PDFPageText(page))
	}
	return strings.Join(pages, "\n\f\n")
}

var (
	hanHeaderName   = regexp.MustCompile(`^(\p{Han}{2,4}(?:·\p{Han}{1,8})?)([ \t　|·｜,，]|$)`)
	latinHeaderName = regexp.MustCompile(`(?i)^([a-z][a-z'-]+(?:[ \t]+[a-z][a-z'-]+){1,2})([ \t|·｜,，]|$)`)
	headerLabel     = regexp.MustCompile(`(?i)^(?:姓名|full[ \t]+name|name)[ \t　]*[:：][ \t　]*`)
)

var resumeHeadings = map[string]bool{
	"简历": true, "个人简历": true, "求职简历": true, "个人信息": true, "基本信息": true,
	"工作经历": true, "项目经历": true, "教育经历": true, "教育背景": true, "实习经历": true, "技能": true,
	"curriculumvitae": true, "personalresume": true, "resume": true, "professionalsummary": true,
}

func resumeHeader(body string) string {
	lines := strings.Split(body, "\n")
	header := true
	name := ""
	for i, line := range lines {
		if strings.ContainsRune(line, '\f') {
			header = true
		}
		if !header {
			continue
		}
		text := strings.TrimSpace(strings.Trim(strings.TrimSpace(line), "#*"))
		if text == "" || resumeHeadings[lineKey(text)] {
			continue
		}
		prefix := headerLabel.FindStringIndex(text)
		search := text
		if prefix != nil {
			search = text[prefix[1]:]
		}
		if match := hanHeaderName.FindStringSubmatchIndex(search); match != nil {
			name = search[match[2]:match[3]]
		} else if match := latinHeaderName.FindStringSubmatchIndex(search); match != nil {
			name = search[match[2]:match[3]]
		}
		header = false
		if name != "" {
			lines[i] = strings.Replace(line, name, "[姓名]", 1)
			for j := i + 1; j < len(lines); j++ {
				// Intake 用空行切页。重复页眉的姓名也要遮住。
				if strings.HasPrefix(strings.TrimSpace(lines[j]), name) {
					lines[j] = strings.Replace(lines[j], name, "[姓名]", 1)
				}
			}
		}
		name = ""
	}
	return strings.Join(lines, "\n")
}

func alignPDF(raw, masked []string, experiences []profile.Experience) ([]PDFLine, bool) {
	claims := make(map[string][]string)
	for _, experience := range experiences {
		for _, claim := range experience.Claims {
			if key := lineKey(claim.Text); key != "" {
				claims[key] = append(claims[key], claim.Code)
			}
		}
	}
	lines := []PDFLine{}
	needsReview := false
	for i, text := range masked {
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		codes := claims[lineKey(raw[i])]
		if codes == nil {
			codes = []string{}
		}
		needs := len(codes) != 1
		lines = append(lines, PDFLine{Number: i + 1, Text: text, ClaimCodes: codes, NeedsReview: needs})
		needsReview = needsReview || needs
	}
	return lines, needsReview
}

func lineKey(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsControl(r) || r == '•' {
			return -1
		}
		return unicode.ToLower(r)
	}, norm.NFKC.String(text))
}
