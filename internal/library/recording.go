package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/voice/transcribe"
)

const RecordingTask = transcribe.Task

type recordingParams struct {
	ApplicationID int64  `json:"application_id"`
	Path          []byte `json:"sealed_path,omitempty"`
	Size          int64  `json:"size,omitempty"`
	ModifiedNS    int64  `json:"modified_ns,omitempty"`
	RemoteID      string `json:"remote_id,omitempty"`
	UsageID       int64  `json:"usage_id,omitempty"`
	Digest        string `json:"digest,omitempty"`
}

type recordingError string

func (e recordingError) Error() string      { return string(e) }
func (e recordingError) TaskReason() string { return string(e) }

func (s *Service) recordingSealer() (*secrets.Sealer, error) {
	file, err := secrets.Open(s.deps.DB.Layout.Root)
	if err != nil {
		return nil, errors.New("无法读取录音路径的加密密钥")
	}
	key, err := file.MasterKey()
	if err != nil {
		return nil, err
	}
	defer clear(key)
	return secrets.NewSealer(key)
}

func (s *Service) ImportRecording(ctx context.Context, appID int64, path string) (int64, error) {
	if s.deps.TestMode || s.deps.Queue == nil {
		return 0, errors.New("当前模式无法导入真实录音")
	}
	info, err := transcribe.CheckFile(path)
	if err != nil {
		return 0, err
	}
	if _, err := transcribe.New(s.deps.DB.Layout.Secrets); err != nil {
		return 0, err
	}
	sealer, err := s.recordingSealer()
	if err != nil {
		return 0, err
	}
	protected, err := sealer.Seal([]byte(path))
	if err != nil {
		return 0, err
	}
	p := recordingParams{ApplicationID: appID, Path: protected, Size: info.Size(), ModifiedNS: info.ModTime().UnixNano()}
	params, err := json.Marshal(p)
	if err != nil {
		return 0, err
	}
	var task tasks.Task
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		if _, err := application(ctx, sqlitegen.New(tx), appID); err != nil {
			return nil, err
		}
		task, err = s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: RecordingTask, Platform: "bailian", Params: params})
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
	return task.ID, err
}

type RecordingStatus struct {
	State string `json:"state"`
	Error string `json:"error"`
}

func (s *Service) RecordingStatus(ctx context.Context, id int64) (RecordingStatus, error) {
	t, err := s.deps.DB.TaskByID(ctx, id)
	if err != nil || t.Kind != RecordingTask {
		return RecordingStatus{}, errors.New("找不到录音导入任务")
	}
	return RecordingStatus{State: t.State, Error: t.LastError.String}, nil
}

// 首次提交前把用量行和检查点一起落盘；重启后查询原任务，避免重复计费。
func (s *Service) saveRecording(ctx context.Context, task *tasks.Task, p *recordingParams) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var changes []store.Change
		if p.UsageID == 0 {
			id, err := transcribe.BeginUsage(ctx, sqlitegen.New(tx), task.ID, task.TraceID)
			if err != nil {
				return nil, err
			}
			p.UsageID = id
			changes = append(changes, store.Change{Table: "usage", ID: id})
		}
		params, err := json.Marshal(p)
		if err != nil {
			return nil, err
		}
		res, err := tx.ExecContext(ctx, "UPDATE tasks SET params = ? WHERE id = ? AND state = 'running' AND lease_until > ? AND params = ?", string(params), task.ID, s.deps.Now().UnixMilli(), task.Params)
		if err != nil {
			return nil, err
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return nil, err
		}
		if rows != 1 {
			return nil, errors.New("录音导入任务的租约已失效")
		}
		task.Params = string(params)
		return changes, nil
	})
}

func (s *Service) recording(ctx context.Context, task tasks.Task) error {
	if s.deps.TestMode {
		return recordingError("自检模式无法导入真实录音")
	}
	var p recordingParams
	if err := json.Unmarshal([]byte(task.Params), &p); err != nil {
		return err
	}
	var app sqlitegen.LibraryApplicationRow
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		app, err = application(ctx, q, p.ApplicationID)
		return err
	})
	if err != nil {
		return err
	}
	c, err := transcribe.New(s.deps.DB.Layout.Secrets)
	if err != nil {
		return recordingError(err.Error())
	}
	if p.RemoteID == "" {
		if p.UsageID != 0 {
			return recordingError("上次提交结果未知，为避免重复计费，请核对百炼用量后重新选择录音")
		}
		sealer, err := s.recordingSealer()
		if err != nil {
			return err
		}
		path, err := sealer.Open(p.Path)
		if err != nil {
			return recordingError("无法读取原录音路径，请重新选择文件")
		}
		tasks.SetProgress(ctx, "正在上传面试录音")
		file, err := c.Upload(ctx, string(path), p.Size, p.ModifiedNS)
		if err != nil {
			return recordingError(err.Error())
		}
		p.Digest = file.Digest
		if found, err := s.recordingImported(ctx, app.ID, p.Digest); err != nil || found {
			return err
		}
		p.Path, p.Size, p.ModifiedNS = nil, 0, 0
		if err := s.saveRecording(ctx, &task, &p); err != nil {
			return err
		}
		p.RemoteID, err = c.Submit(ctx, file)
		if err != nil {
			return recordingError(fmt.Sprintf("%s，请核对百炼用量后重新导入", err))
		}
		// 即使此刻应用正在关闭，也要保存百炼已接受的任务编号。
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		err = s.saveRecording(saveCtx, &task, &p)
		cancel()
		if err != nil {
			return err
		}
	} else if found, err := s.recordingImported(ctx, app.ID, p.Digest); err != nil || found {
		return err
	}

	tasks.SetProgress(ctx, "正在等待百炼转写")
	result, err := c.Wait(ctx, p.RemoteID)
	if saveErr := transcribe.FinishUsage(ctx, s.deps.DB, p.UsageID, result.Seconds); saveErr != nil {
		return saveErr
	}
	if err != nil {
		return recordingError(err.Error())
	}
	tasks.SetProgress(ctx, "正在去除姓名并提炼个人面经")
	_, err = s.importPersonal(ctx, task, app.ID, result.Text, recordingKey(app.ID, p.Digest))
	return err
}

func recordingKey(appID int64, digest string) string {
	return fmt.Sprintf("recording:%d:%s", appID, digest)
}

func (s *Service) recordingImported(ctx context.Context, appID int64, digest string) (bool, error) {
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		_, err := q.LibraryPersonalByURL(ctx, sqlitegen.LibraryPersonalByURLParams{Url: recordingKey(appID, digest), ApplicationID: idValue(appID)})
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}
