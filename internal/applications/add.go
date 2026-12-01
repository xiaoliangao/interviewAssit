package applications

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/apply"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/web"
)

const (
	ResumeTailor   = "tailor"
	ResumePDF      = "pdf"
	ResumeExisting = "existing"
)

type ResumeChoice struct {
	Mode        string `json:"mode,omitempty"`
	VersionID   int64  `json:"version_id,omitempty"`
	PDFPath     string `json:"pdf_path,omitempty"`
	PDFImportID int64  `json:"pdf_import_id,omitempty"`
	Confirmed   bool   `json:"confirmed,omitempty"`
}

type AddInput struct {
	URL             string       `json:"url,omitempty"`
	JD              string       `json:"jd,omitempty"`
	Company         string       `json:"company,omitempty"`
	Title           string       `json:"title,omitempty"`
	City            string       `json:"city,omitempty"`
	TargetID        int64        `json:"target_id,omitempty"`
	Status          apply.Status `json:"status,omitempty"`
	AppliedAt       int64        `json:"applied_at,omitempty"`
	Channel         string       `json:"channel,omitempty"`
	Resume          ResumeChoice `json:"resume"`
	Duplicate       string       `json:"duplicate,omitempty"` // update 或 new
	JobID           int64        `json:"job_id,omitempty"`    // update 时选中的岗位
	RequestKey      string       `json:"request_key,omitempty"`
	DeferResume     bool         `json:"-"`
	ModelContext    ModelContext `json:"-"`
	channelExplicit bool
}

type Candidate struct {
	JobID         int64  `json:"job_id"`
	ApplicationID *int64 `json:"application_id"`
	Title         string `json:"title"`
	Company       string `json:"company"`
	City          string `json:"city,omitempty"`
	URL           string `json:"url,omitempty"`
	Platform      string `json:"platform"`
}

type AddResult struct {
	Kind        string             `json:"kind"` // need_jd、need_details、duplicates、review_pdf、added、tailor_queued
	Application *apply.Application `json:"application,omitempty"`
	Candidates  []Candidate        `json:"candidates,omitempty"`
	PDF         *PDFReview         `json:"pdf,omitempty"`
	TaskID      int64              `json:"task_id,omitempty"`
}

func (s *Service) Add(ctx context.Context, in AddInput) (AddResult, error) {
	if s.deps.Jobs == nil {
		return AddResult{}, errors.New("岗位库不可用")
	}
	in.channelExplicit = strings.TrimSpace(in.Channel) != ""
	if in.RequestKey != "" {
		if previous, err := s.previousAdd(ctx, in.RequestKey); !errors.Is(err, sql.ErrNoRows) {
			return previous, err
		}
	}
	if err := s.validateAdd(ctx, &in); err != nil {
		return AddResult{}, err
	}
	post, missing, err := s.readPosting(ctx, in)
	if err != nil || missing != "" {
		return AddResult{Kind: missing}, err
	}

	s.addMu.Lock()
	defer s.addMu.Unlock()

	// 同一个操作重试时仍落到原岗位；用户点「新建」可另给一次操作编号。
	if in.RequestKey != "" {
		if previous, err := s.previousAdd(ctx, in.RequestKey); err == nil {
			return previous, nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return AddResult{}, err
		}
	}
	candidates, err := s.duplicates(ctx, in.TargetID, post.Company, post.Title)
	if err != nil {
		return AddResult{}, err
	}
	if in.RequestKey != "" && in.Duplicate == "" && len(candidates) != 0 {
		err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			job, err := sqlitegen.New(tx).JobsByIdentity(ctx, sqlitegen.JobsByIdentityParams{
				Platform: jobs.PlatformManual, ExternalID: manualIdentity(in.RequestKey),
			})
			if err == nil {
				candidates = slices.DeleteFunc(candidates, func(c Candidate) bool { return c.JobID == job.ID })
			}
			return err
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return AddResult{}, err
		}
	}
	if len(candidates) != 0 && in.Duplicate == "" {
		return AddResult{Kind: "duplicates", Candidates: candidates}, nil
	}
	if in.Duplicate == "update" && !slices.ContainsFunc(candidates, func(c Candidate) bool { return c.JobID == in.JobID }) {
		return AddResult{}, errors.New("请选择当前列出的同名岗位")
	}
	var pdf *PDFReview
	if in.Resume.Mode == ResumePDF {
		pdf, err = s.reviewPDF(ctx, in.Resume)
		if err != nil {
			return AddResult{}, err
		}
		if pdf.NeedsReview && !in.Resume.Confirmed {
			return AddResult{Kind: "review_pdf", PDF: pdf}, nil
		}
	}
	var file *apply.ResumeFile
	if in.Resume.Mode == ResumeExisting {
		if err := s.checkVersion(ctx, in.Resume.VersionID, in.TargetID); err != nil {
			return AddResult{}, err
		}
		if in.Status == apply.StatusApplied {
			value, err := s.deps.Resumes.Final(ctx, in.Resume.VersionID)
			if err != nil {
				return AddResult{}, err
			}
			file = &value
		}
	}

	jobID, err := s.upsertManual(ctx, in, post)
	if err != nil {
		return AddResult{}, err
	}
	result, err := s.saveManual(ctx, in, jobID, pdf)
	if err != nil {
		return result, err
	}
	if in.Status == apply.StatusApplied && in.Resume.Mode != ResumeTailor {
		if err := s.finishManual(ctx, result.Application.ID, post.JD, file, pdf, in.AppliedAt); err != nil {
			return result, err
		}
		app, err := s.Get(ctx, result.Application.ID)
		if err != nil {
			return result, err
		}
		result.Application = &app
	}
	if in.RequestKey != "" && result.Kind != "tailor_queued" {
		err = s.rememberAdd(ctx, in.RequestKey, result)
	}
	return result, err
}

func (s *Service) validateAdd(ctx context.Context, in *AddInput) error {
	in.JD, in.URL = strings.TrimSpace(in.JD), strings.TrimSpace(in.URL)
	if in.JD == "" && in.URL == "" {
		return errors.New("请提供岗位链接或 JD")
	}
	if len(in.JD) > 400_000 || !utf8.ValidString(in.JD) {
		return errors.New("JD 太长或无法读取")
	}
	if in.URL != "" {
		var err error
		in.URL, err = webURL(in.URL)
		if err != nil {
			return err
		}
	}
	if in.TargetID < 0 {
		return errors.New("求职方向无效")
	}
	if in.TargetID == 0 && s.deps.Profile != nil {
		id, err := s.deps.Profile.CurrentTarget(ctx)
		if err != nil {
			return err
		}
		in.TargetID = id
	}
	if in.TargetID <= 0 {
		return errors.New("请先选择求职方向")
	}
	if in.Status == "" {
		in.Status = apply.StatusDraft
	}
	if in.Status != apply.StatusDraft && in.Status != apply.StatusApplied {
		return errors.New("添加投递只支持还没投或已投递")
	}
	if in.AppliedAt < 0 || in.AppliedAt > s.deps.Now().UnixMilli() ||
		(in.AppliedAt != 0 && in.Status != apply.StatusApplied) {
		return errors.New("投递日期无效")
	}
	in.Channel = strings.TrimSpace(in.Channel)
	if in.Channel == "" {
		in.Channel = "manual"
	}
	if len(in.Channel) > 80 || strings.ContainsFunc(in.Channel, unicode.IsControl) {
		return errors.New("投递渠道无效")
	}
	switch in.Duplicate {
	case "", "new":
		if in.JobID != 0 {
			return errors.New("更新同名岗位需要选择「更新已有」")
		}
	case "update":
		if in.JobID <= 0 {
			return errors.New("请选择要更新的岗位")
		}
	default:
		return errors.New("同名岗位的处理方式无效")
	}
	if in.DeferResume && in.Status == apply.StatusDraft {
		in.Resume = ResumeChoice{}
		return nil
	}
	if in.Resume.Mode == "" {
		in.Resume.Mode = ResumeTailor
	}
	switch in.Resume.Mode {
	case ResumeTailor:
		if s.deps.Queue == nil || s.deps.Resumes == nil {
			return errors.New("定制简历任务不可用")
		}
	case ResumeExisting:
		if in.Resume.VersionID <= 0 || (in.Status == apply.StatusApplied && s.deps.Resumes == nil) {
			return errors.New("请选择已有简历版本")
		}
	case ResumePDF:
		if (in.Resume.PDFImportID <= 0 && strings.TrimSpace(in.Resume.PDFPath) == "") ||
			(in.Resume.Confirmed && in.Resume.PDFImportID <= 0) {
			return errors.New("请选择 PDF，再确认导入结果")
		}
	default:
		return errors.New("简历录入方式无效")
	}
	return nil
}

const postingSchema = `{"type":"object","additionalProperties":false,
"required":["company","title","city","jd"],"properties":{
"company":{"type":"string","maxLength":200},"title":{"type":"string","maxLength":200},
"city":{"type":"string","maxLength":100},"jd":{"type":"string","maxLength":20000}}}`

func (s *Service) readPosting(ctx context.Context, in AddInput) (jobs.Posting, string, error) {
	post := jobs.Posting{
		URL: in.URL, JD: in.JD, Company: strings.TrimSpace(in.Company), Title: strings.TrimSpace(in.Title),
		City: strings.TrimSpace(in.City), Platform: jobs.PlatformManual, Source: jobs.FromManual, Detail: jobs.Full,
	}
	if in.JD != "" {
		if post.Company == "" || post.Title == "" {
			parsed, err := s.extractPosting(ctx, in.JD, in.ModelContext)
			if err == nil {
				fillPosting(&post, parsed)
			} else if ctx.Err() != nil {
				return post, "", ctx.Err()
			}
		}
		if post.Company == "" || post.Title == "" {
			return post, "need_details", nil
		}
		return post, "", nil
	}
	if s.deps.Fetch != nil {
		found, err := s.deps.Fetch.Fetch(ctx, in.URL)
		if err == nil && strings.TrimSpace(found.Text) != "" {
			parsed, err := s.extractPosting(ctx, found.Text, in.ModelContext)
			if err == nil && parsed.JD != "" && parsed.Company != "" && parsed.Title != "" {
				fillPosting(&post, parsed)
				return post, "", nil
			}
		} else if errors.Is(err, web.ErrAddress) || errors.Is(err, web.ErrLinkOnly) {
			return post, "need_jd", nil
		}
	}
	if err := ctx.Err(); err != nil {
		return post, "", err
	}
	if s.deps.Postings != nil {
		rows, err := s.deps.Postings.ReadPostings(ctx, in.URL, 2)
		if err == nil && len(rows) == 1 && rows[0].Detail != jobs.Summary &&
			strings.TrimSpace(rows[0].JD) != "" && strings.TrimSpace(rows[0].Company) != "" && strings.TrimSpace(rows[0].Title) != "" {
			fillPosting(&post, rows[0])
			post.Fields, post.JobType, post.Deadline = rows[0].Fields, rows[0].JobType, rows[0].Deadline
			return post, "", nil
		}
	}
	if err := ctx.Err(); err != nil {
		return post, "", err
	}
	return post, "need_jd", nil
}

func (s *Service) extractPosting(ctx context.Context, body string, meta ModelContext) (jobs.Posting, error) {
	var parsed jobs.Posting
	if s.deps.Caller == nil || len(body) > 400_000 {
		return parsed, nil
	}
	if err := s.extract(ctx, "application-posting-v1", "从外部资料原文中识别唯一的招聘岗位。"+
		"company、title、city 和 jd 都须是可核对的连续原文。jd 包含岗位职责和要求。"+
		"登录页、导航或多个无法区分的岗位都留空。没有原文就留空，不猜测。",
		postingSchema, body, meta, &parsed); err != nil {
		return jobs.Posting{}, err
	}
	for _, dst := range []*string{&parsed.Company, &parsed.Title, &parsed.City, &parsed.JD} {
		*dst = strings.TrimSpace(*dst)
		if !strings.Contains(body, *dst) {
			*dst = ""
		}
	}
	return parsed, nil
}

func fillPosting(post *jobs.Posting, parsed jobs.Posting) {
	for _, field := range []struct {
		dst   *string
		value string
	}{
		{&post.Company, parsed.Company}, {&post.Title, parsed.Title}, {&post.City, parsed.City}, {&post.JD, parsed.JD},
	} {
		if *field.dst == "" {
			*field.dst = strings.TrimSpace(field.value)
		}
	}
}

func (s *Service) duplicates(ctx context.Context, targetID int64, company, title string) ([]Candidate, error) {
	candidates := []Candidate{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).ApplicationDuplicates(ctx, sqlitegen.ApplicationDuplicatesParams{
			TargetID: targetID, Company: jobs.NormalizeCompany(company),
			TitleKey: strings.ToLower(strings.NewReplacer(" ", "", "　", "").Replace(strings.TrimSpace(title))),
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			candidates = append(candidates, Candidate{
				JobID: row.JobID, ApplicationID: intPtr(row.ApplicationID), Title: row.Title,
				Company: row.Company, City: row.City.String, URL: row.Url.String, Platform: row.Platform,
			})
		}
		return nil
	})
	return candidates, err
}

func (s *Service) upsertManual(ctx context.Context, in AddInput, post jobs.Posting) (int64, error) {
	if in.Duplicate == "update" {
		job, err := s.deps.Jobs.Get(ctx, in.JobID)
		if err != nil {
			return 0, err
		}
		post.Platform, post.ExternalID, post.Company = job.Platform, job.ExternalID, job.Company
		if job.URL != "" && post.URL == "" {
			post.URL = job.URL
		}
		if post.City == "" {
			post.City = job.City
		}
		if post.JobType == "" {
			post.JobType = job.JobType
		}
		if post.Deadline == 0 && job.Deadline != nil {
			post.Deadline = *job.Deadline
		}
		post.Category = job.Category
		if post.Fields == nil && post.JD == job.JD {
			err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
				row, err := sqlitegen.New(tx).JobsByID(ctx, job.ID)
				if err != nil || !row.PageFields.Valid {
					return err
				}
				return json.Unmarshal([]byte(row.PageFields.String), &post.Fields)
			})
			if err != nil {
				return 0, err
			}
		}
	} else {
		post.ExternalID = manualIdentity(in.RequestKey)
	}
	result, err := s.deps.Jobs.Upsert(ctx, []jobs.Posting{post})
	if err != nil {
		return 0, err
	}
	for _, ids := range [][]int64{result.Added, result.Updated, result.Unchanged} {
		if len(ids) != 0 {
			return ids[0], nil
		}
	}
	return 0, errors.New("岗位入库未返回编号")
}

func (s *Service) checkVersion(ctx context.Context, versionID, targetID int64) error {
	return s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		target, err := sqlitegen.New(tx).ApplicationResumeTarget(ctx, versionID)
		if err != nil {
			return err
		}
		if targetID != target {
			return errors.New("这版简历属于另一个求职方向")
		}
		return nil
	})
}

func manualIdentity(requestKey string) string {
	if requestKey == "" {
		return "manual:" + rand.Text()
	}
	return "manual:" + digest([]byte(requestKey))
}

func (s *Service) saveManual(ctx context.Context, in AddInput, jobID int64, pdf *PDFReview) (AddResult, error) {
	result := AddResult{Kind: "added"}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q, now := sqlitegen.New(tx), s.deps.Now().UnixMilli()
		app, _, err := ensure(ctx, q, jobID, in.TargetID, in.Channel, now)
		if err != nil {
			return nil, err
		}
		isDraft := canStartApply(apply.Status(app.Status))
		if in.Status == apply.StatusApplied && app.Status != string(apply.StatusDraft) &&
			app.Status != string(apply.StatusGreeted) && app.Status != string(apply.StatusApplied) &&
			in.AppliedAt != 0 && (!app.AppliedAt.Valid || app.AppliedAt.Int64 != in.AppliedAt) {
			return nil, errors.New("已有后续进度，请在详情中更正投递日期")
		}
		if in.channelExplicit {
			if _, err := q.ApplicationUpdateManualChannel(ctx, sqlitegen.ApplicationUpdateManualChannelParams{
				ID: app.ID, Channel: in.Channel, NowMs: now,
			}); err != nil {
				return nil, err
			}
		}
		if err := putSetting(ctx, q, settingKey("apply.manual", app.ID), "true", now); err != nil {
			return nil, err
		}
		changes := []store.Change{{Table: "applications", ID: app.ID}, {Table: "settings"}}
		if in.Resume.Mode == ResumeExisting && in.Status == apply.StatusDraft && isDraft {
			if _, err := s.attachVersion(ctx, q, app.ID, in.Resume.VersionID); err != nil {
				return nil, err
			}
		}
		var pdfID int64
		if pdf != nil && isDraft && in.Status == apply.StatusDraft {
			if _, err := s.attachVersion(ctx, q, app.ID, 0); err != nil {
				return nil, err
			}
		}
		if pdf != nil {
			pdfID = pdf.ImportID
		}
		if in.Resume.Mode != "" && (isDraft || in.Status == apply.StatusApplied && in.Resume.Mode != ResumeTailor) {
			if in.Resume.Mode != ResumeTailor {
				if err := putSetting(ctx, q, settingKey("apply.active_tailor", app.ID), "0", now); err != nil {
					return nil, err
				}
			}
			if err := putSetting(ctx, q, settingKey("apply.pdf", app.ID), strconv.FormatInt(pdfID, 10), now); err != nil {
				return nil, err
			}
		}
		if in.Resume.Mode == ResumeTailor {
			var applicationID int64
			if isDraft || in.Status == apply.StatusApplied {
				applicationID = app.ID
			}
			task, err := s.enqueueTailor(ctx, tx, TailorInput{
				ApplicationID: applicationID, JobID: jobID, TargetID: in.TargetID,
				Applied: in.Status == apply.StatusApplied, AppliedAt: in.AppliedAt,
			}, in.RequestKey, in.ModelContext.TraceID)
			if err != nil {
				return nil, err
			}
			result.Kind, result.TaskID = "tailor_queued", task.ID
			changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
		}
		app, err = q.ApplicationGet(ctx, app.ID)
		if err != nil {
			return nil, err
		}
		v := view(app)
		result.Application = &v
		if in.RequestKey != "" && result.Kind == "tailor_queued" {
			if err := rememberAdd(ctx, q, in.RequestKey, result, now); err != nil {
				return nil, err
			}
		}
		return changes, nil
	})
	return result, err
}

func (s *Service) finishManual(ctx context.Context, appID int64, jd string, file *apply.ResumeFile, pdf *PDFReview, appliedAt int64) error {
	parts, err := s.snapshotInputs(ctx, apply.FreezeInput{ApplicationID: appID, JD: jd, Resume: file})
	if err != nil {
		return err
	}
	if pdf != nil {
		body, err := s.attachmentPDF(ctx, pdf.AttachmentID)
		if err != nil {
			return err
		}
		parts = append(parts, store.SnapshotInput{
			ApplicationID: appID, Kind: SnapshotResume, Origin: "uploaded",
			Body: body, RedactedText: []byte(pdf.RedactedText),
		})
	}
	for _, part := range parts {
		rows, err := s.deps.DB.ListSnapshots(ctx, appID, part.Kind)
		if err != nil {
			return err
		}
		if len(rows) != 0 {
			latest := rows[len(rows)-1]
			if latest.Sha256 == digest(part.Body) && latest.Origin == firstOrigin(part.Origin) &&
				latest.TemplateVersion.String == part.TemplateVersion && latest.EngineVersion.String == part.EngineVersion {
				continue
			}
		}
		if _, err := s.deps.DB.SaveSnapshot(ctx, part); err != nil {
			return err
		}
	}
	if file != nil {
		if err := s.deps.Resumes.Freeze(ctx, file.VersionID); err != nil {
			return err
		}
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ApplicationGet(ctx, appID)
		if err != nil {
			return nil, err
		}
		now := s.deps.Now().UnixMilli()
		var changes []store.Change
		if pdf != nil || file != nil {
			var versionID int64
			if file != nil {
				versionID = file.VersionID
				if err := putSetting(ctx, q, settingKey("apply.pdf", appID), "0", now); err != nil {
					return nil, err
				}
				changes = append(changes, store.Change{Table: "settings"})
			}
			versionChanges, err := s.attachVersion(ctx, q, appID, versionID)
			if err != nil {
				return nil, err
			}
			changes = append(changes, versionChanges...)
		}
		switch apply.Status(row.Status) {
		case apply.StatusDraft, apply.StatusGreeted, apply.StatusApplied:
			statusChanges, err := setStatus(ctx, q, row, apply.StatusApplied, apply.BasisManual, "手动登记为已投递", appliedAt, now, true)
			return append(changes, statusChanges...), err
		default:
			// 用户已更新后续进度时，补齐快照即可。
			return changes, nil
		}
	})
}

func firstOrigin(origin string) string {
	if origin == "" {
		return "generated"
	}
	return origin
}

func addKey(requestKey string) string { return "apply.add." + digest([]byte(requestKey)) }

func (s *Service) previousAdd(ctx context.Context, requestKey string) (AddResult, error) {
	var result AddResult
	raw, err := s.deps.DB.GetSetting(ctx, addKey(requestKey))
	if err != nil {
		return result, err
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return result, err
	}
	if result.Application != nil {
		app, err := s.Get(ctx, result.Application.ID)
		if err != nil {
			return result, err
		}
		result.Application = &app
	}
	return result, nil
}

func (s *Service) rememberAdd(ctx context.Context, key string, result AddResult) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := rememberAdd(ctx, sqlitegen.New(tx), key, result, s.deps.Now().UnixMilli())
		return []store.Change{{Table: "settings"}}, err
	})
}

func rememberAdd(ctx context.Context, q *sqlitegen.Queries, key string, result AddResult, now int64) error {
	raw, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("无法记录添加投递的结果：%w", err)
	}
	return putSetting(ctx, q, addKey(key), string(raw), now)
}
