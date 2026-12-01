package library

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/browser"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	"cv/internal/web"
)

func (s *Service) collect(ctx context.Context, task tasks.Task) error {
	var params collectParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return err
	}
	if params.TargetID <= 0 || params.ApplicationID <= 0 {
		return errors.New("面经采集任务缺少投递或求职方向")
	}

	ctx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.active[ctx] = activeCollection{targetID: params.TargetID, cancel: cancel}
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		delete(s.active, ctx)
		s.mu.Unlock()
	}()

	var app sqlitegen.LibraryApplicationRow
	if err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		app, err = application(ctx, q, params.ApplicationID)
		return err
	}); err != nil {
		return err
	}
	if app.Stopped || app.TargetID != params.TargetID || !formallyApplied(app) {
		return nil
	}
	if s.deps.Web == nil {
		if s.deps.TestMode {
			return nil
		}
		return errors.New("面经所需的联网搜索尚未接入")
	}
	query := strings.Join([]string{app.Company, app.Role, "面经"}, " ")
	results, err := s.deps.Web.Search(ctx, query, web.SearchOptions{
		Limit: 10, TaskID: task.ID, TraceID: task.TraceID,
	})
	if err != nil {
		return err
	}

	var firstError error
	seenURL := make(map[string]bool)
	var read, attempts int
	var hasFlow bool
	for _, item := range results.Items {
		if attempts == 5 {
			break
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		link, site, err := sourceURL(item.URL)
		if err != nil || seenURL[link] {
			continue
		}
		seenURL[link] = true
		var stored bool
		if err := s.read(ctx, func(q *sqlitegen.Queries) error {
			var err error
			stored, err = q.LibraryPublicSeen(ctx, publicSeenArgs(app, link))
			return err
		}); err != nil {
			return err
		}
		if stored {
			continue
		}
		if !s.deps.TestMode {
			if err := s.deps.Queue.Wait(ctx, ""); err != nil {
				return err
			}
		}
		attempts++
		page, err := s.deps.Web.Fetch(ctx, link)
		linkOnly := errors.Is(err, web.ErrLinkOnly)
		if err != nil && !linkOnly {
			var blocked *browser.BlockedError
			var changed *browser.StructureError
			if errors.As(err, &blocked) || errors.As(err, &changed) ||
				errors.Is(err, browser.ErrPaused) || errors.Is(err, browser.ErrOffline) || ctx.Err() != nil {
				return err
			}
			if firstError == nil {
				firstError = err
			}
			continue
		}
		if canonical, canonicalSite, err := sourceURL(page.FinalURL); err == nil {
			if canonical != link && seenURL[canonical] {
				continue
			}
			link, site = canonical, canonicalSite
			seenURL[link] = true
		}
		body := strings.TrimSpace(page.Text)
		if !linkOnly && body == "" {
			continue
		}
		read++
		_, setFlow, err := s.processNote(ctx, task, app, note{
			url: link, site: site, body: body, linkOnly: linkOnly,
		}, !hasFlow)
		if err != nil {
			return err
		}
		hasFlow = hasFlow || setFlow
	}
	if read == 0 && firstError != nil {
		return firstError
	}
	_, err = s.Brief(ctx, app.ID)
	return err
}
