package feeds

import (
	"database/sql"

	"cv/internal/store/sqlitegen"
)

type Source struct {
	hasCampus    bool
	ID           int64  `json:"id"`
	Kind         string `json:"kind"`
	Name         string `json:"name"`
	URL          string `json:"url"`
	Enabled      bool   `json:"enabled"`
	CheckedAt    int64  `json:"checked_at"`
	Version      string `json:"version"`
	ETag         string `json:"etag"`
	LastModified string `json:"last_modified"`
	LastError    string `json:"last_error"`
}

func sourceView(r sqlitegen.FeedSource) Source {
	return Source{
		hasCampus:    r.MatchKey != "",
		ID:           r.ID,
		Kind:         r.Kind,
		Name:         r.Name,
		URL:          r.Url,
		Enabled:      r.Enabled,
		CheckedAt:    r.CheckedAt,
		Version:      r.Version,
		ETag:         r.Etag,
		LastModified: r.LastModified,
		LastError:    r.LastError,
	}
}

type Entry struct {
	// Source 来自校招扩展；nil 表示普通 RSS 或 Atom 条目。
	Source          *string `json:"source,omitempty"`
	ExternalID      string  `json:"external_id"`
	Company         string  `json:"company"`
	Position        string  `json:"position"`
	JobType         string  `json:"job_type"`
	Cohort          string  `json:"cohort"`
	Degree          string  `json:"degree"`
	Ownership       string  `json:"ownership"`
	Industry        string  `json:"industry"`
	Location        string  `json:"location"`
	UpdateDate      string  `json:"update_date"`
	Deadline        string  `json:"deadline"`
	DeadlineRaw     string  `json:"deadline_raw"`
	ApplyURL        string  `json:"apply_url"`
	Email           string  `json:"email"`
	AnnouncementURL string  `json:"announcement_url"`
	Notes           string  `json:"notes"`
	Title           string  `json:"title"`
	Link            string  `json:"link"`
	PublishedAt     int64   `json:"published_at"`
}

type Post struct {
	Entry
	ID          int64  `json:"id"`
	SourceID    int64  `json:"source_id"`
	FirstSeenAt int64  `json:"first_seen_at"`
	ChangedAt   int64  `json:"changed_at"`
	ContentHash string `json:"content_hash"`
	State       string `json:"state"`
	Relevance   string `json:"relevance"`
	Reason      string `json:"reason"`
	UpdatedAt   int64  `json:"updated_at"`
}

func postView(r sqlitegen.FeedPost) Post {
	var source *string
	if r.CampusSource.Valid {
		source = &r.CampusSource.String
	}
	return Post{Entry: Entry{
		Source:          source,
		ExternalID:      r.ExternalID,
		Company:         r.Company,
		Position:        r.Position,
		JobType:         r.JobType,
		Cohort:          r.Cohort,
		Degree:          r.Degree,
		Ownership:       r.Ownership,
		Industry:        r.Industry,
		Location:        r.Location,
		UpdateDate:      r.UpdateDate,
		Deadline:        r.Deadline,
		DeadlineRaw:     r.DeadlineRaw,
		ApplyURL:        r.ApplyUrl,
		Email:           r.Email,
		AnnouncementURL: r.AnnouncementUrl,
		Notes:           r.Notes,
		Title:           r.Title,
		Link:            r.Link,
		PublishedAt:     r.PublishedAt,
	},
		ID:          r.ID,
		SourceID:    r.SourceID,
		FirstSeenAt: r.FirstSeenAt,
		ChangedAt:   r.ChangedAt,
		ContentHash: r.ContentHash,
		State:       r.State,
		Relevance:   r.Relevance,
		Reason:      r.Reason,
		UpdatedAt:   r.UpdatedAt,
	}
}

func (e Entry) params() sqlitegen.FeedUpsertParams {
	var source sql.NullString
	if e.Source != nil {
		source = sql.NullString{String: *e.Source, Valid: true}
	}
	return sqlitegen.FeedUpsertParams{
		CampusSource:    source,
		ExternalID:      e.ExternalID,
		Company:         e.Company,
		Position:        e.Position,
		JobType:         e.JobType,
		Cohort:          e.Cohort,
		Degree:          e.Degree,
		Ownership:       e.Ownership,
		Industry:        e.Industry,
		Location:        e.Location,
		UpdateDate:      e.UpdateDate,
		Deadline:        e.Deadline,
		DeadlineRaw:     e.DeadlineRaw,
		ApplyUrl:        e.ApplyURL,
		Email:           e.Email,
		AnnouncementUrl: e.AnnouncementURL,
		Notes:           e.Notes,
		Title:           e.Title,
		Link:            e.Link,
		PublishedAt:     e.PublishedAt,
	}
}
