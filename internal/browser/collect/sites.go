package collect

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"slices"
	"strings"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const sitesSetting = "collect.sites"

//go:embed sites.json
var builtinSitesJSON []byte

var builtinSites = func() []Site {
	var sites []Site
	if err := json.Unmarshal(builtinSitesJSON, &sites); err != nil {
		panic(err)
	}
	return sites
}()

type Site struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	Source string `json:"source,omitempty"`
}

type siteEdits struct {
	Added   []Site   `json:"added"`
	Removed []string `json:"removed"`
}

func siteKey(raw string) string {
	address, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	address.Host = strings.ToLower(address.Host)
	address.Path = strings.TrimRight(address.Path, "/")
	address.RawQuery = address.Query().Encode()
	return address.String()
}

func (s *Service) validateSite(site Site) (Site, error) {
	site.Name, site.URL = strings.TrimSpace(site.Name), strings.TrimSpace(site.URL)
	site.Source = "custom"
	if site.Name == "" || s.validate(site.URL) != nil || browser.PlatformOf(site.URL) == jobs.PlatformBOSS {
		return Site{}, errors.New("官网需要名称及有效的公开 HTTPS 地址")
	}
	return site, nil
}

func siteSettings(ctx context.Context, q *sqlitegen.Queries) (siteEdits, error) {
	var edits siteEdits
	raw, err := q.GetSetting(ctx, sitesSetting)
	if errors.Is(err, sql.ErrNoRows) {
		return edits, nil
	}
	if err != nil {
		return edits, err
	}
	err = json.Unmarshal([]byte(raw), &edits)
	return edits, err
}

func (s *Service) Sites(ctx context.Context) ([]Site, error) {
	sites := make([]Site, 0, len(builtinSites))
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		edits, err := siteSettings(ctx, q)
		if err != nil {
			return err
		}
		starred, err := q.CollectStarredSites(ctx)
		if err != nil {
			return err
		}
		seen := make(map[string]bool)
		add := func(site Site, source string) {
			key := siteKey(site.URL)
			if seen[key] || slices.Contains(edits.Removed, key) || s.validate(site.URL) != nil || browser.PlatformOf(site.URL) == jobs.PlatformBOSS {
				return
			}
			seen[key] = true
			site.Source = source
			sites = append(sites, site)
		}
		for _, site := range edits.Added {
			add(site, "custom")
		}
		for _, site := range starred {
			add(Site{Name: site.Name, URL: site.Url}, "starred")
		}
		for _, site := range builtinSites {
			add(site, "builtin")
		}
		return nil
	})
	return sites, err
}

func (s *Service) changeSites(ctx context.Context, change func(*siteEdits)) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := s.changeSitesTx(ctx, tx, change)
		return []store.Change{{Table: "settings"}}, err
	})
}

func (s *Service) changeSitesTx(ctx context.Context, tx *sql.Tx, change func(*siteEdits)) error {
	q := sqlitegen.New(tx)
	edits, err := siteSettings(ctx, q)
	if err != nil {
		return err
	}
	change(&edits)
	raw, err := json.Marshal(edits)
	if err != nil {
		return err
	}
	return q.SaveCollectSetting(ctx, sqlitegen.SaveCollectSettingParams{Key: sitesSetting, Value: string(raw), UpdatedAt: s.deps.Now().UnixMilli()})
}

func addSites(edits *siteEdits, sites []Site) {
	for _, site := range sites {
		key := siteKey(site.URL)
		edits.Removed = slices.DeleteFunc(edits.Removed, func(removed string) bool { return removed == key })
		edits.Added = slices.DeleteFunc(edits.Added, func(other Site) bool { return siteKey(other.URL) == key })
		edits.Added = append(edits.Added, site)
	}
}

func (s *Service) AddSiteTx(ctx context.Context, tx *sql.Tx, site Site) error {
	site, err := s.validateSite(site)
	if err != nil {
		return err
	}
	return s.changeSitesTx(ctx, tx, func(edits *siteEdits) { addSites(edits, []Site{site}) })
}

func (s *Service) AddSite(ctx context.Context, site Site) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return []store.Change{{Table: "settings"}}, s.AddSiteTx(ctx, tx, site)
	})
}

func (s *Service) RemoveSite(ctx context.Context, rawURL string) error {
	if err := s.validate(rawURL); err != nil {
		return err
	}
	key := siteKey(rawURL)
	return s.changeSites(ctx, func(edits *siteEdits) {
		edits.Added = slices.DeleteFunc(edits.Added, func(site Site) bool { return siteKey(site.URL) == key })
		if !slices.Contains(edits.Removed, key) {
			edits.Removed = append(edits.Removed, key)
		}
	})
}

type ImportResult struct {
	Imported int `json:"imported"`
}

func (s *Service) ImportSitesCSV(ctx context.Context, data string) (ImportResult, error) {
	src := csv.NewReader(strings.NewReader(strings.TrimPrefix(data, "\ufeff")))
	src.FieldsPerRecord = 2
	seen := make(map[string]bool)
	var sites []Site
	for row := 1; ; row++ {
		fields, err := src.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return ImportResult{}, fmt.Errorf("官网 CSV 第 %d 行应为两列", row)
		}
		name, raw := strings.TrimSpace(fields[0]), strings.TrimSpace(fields[1])
		if row == 1 && (strings.EqualFold(name, "name") || name == "名称" || name == "公司") &&
			(strings.EqualFold(raw, "url") || raw == "网址" || raw == "官网") {
			continue
		}
		site, err := s.validateSite(Site{Name: name, URL: raw})
		if err != nil {
			return ImportResult{}, fmt.Errorf("官网 CSV 第 %d 行：%w", row, err)
		}
		key := siteKey(site.URL)
		if !seen[key] {
			seen[key] = true
			sites = append(sites, site)
		}
	}
	if len(sites) == 0 {
		return ImportResult{}, nil
	}
	if err := s.changeSites(ctx, func(edits *siteEdits) { addSites(edits, sites) }); err != nil {
		return ImportResult{}, err
	}
	return ImportResult{Imported: len(sites)}, nil
}
