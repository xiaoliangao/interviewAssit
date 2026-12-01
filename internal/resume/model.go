package resume

import (
	"fmt"
	"net/url"
	"strings"
	"unicode"
)

const DefaultTemplate = "classic"

type Resume struct {
	Name      string  `json:"name"`
	Intent    string  `json:"intent"`
	Phone     string  `json:"phone"`
	Email     string  `json:"email"`
	GitHub    string  `json:"github"`
	Education []Entry `json:"education"`
	Work      []Entry `json:"work"`
	Projects  []Entry `json:"projects"`
	Awards    []Entry `json:"awards"`
	Skills    []Item  `json:"skills"`
	Summary   []Item  `json:"summary,omitempty"`
}

type Entry struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Degree string `json:"degree"`
	Start  string `json:"start"`
	End    string `json:"end"`
	Note   string `json:"note"`
	Items  []Item `json:"items"`
}

type Item struct {
	ID    string `json:"id"`
	Parts []Part `json:"parts"`
}

type Part struct {
	Text    string `json:"text"`
	ClaimID string `json:"claimId"`
}

type Field struct {
	Path   string
	Text   string
	ItemID string
}

// CleanText 同时用于排版和回读，以免过滤规则产生误报。
func CleanText(value string) string {
	return strings.Map(func(r rune) rune {
		switch r {
		case '\r':
			return -1
		case '\t':
			return ' '
		case '\n':
			return r
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n"))
}

type renderPart struct {
	Text string `json:"text"`
	URI  string `json:"uri"`
}

type renderItem struct {
	Parts     []renderPart `json:"parts"`
	MarkerURI string       `json:"markerUri"`
}

type renderEntry struct {
	Title  string       `json:"title"`
	Detail string       `json:"detail"`
	Degree string       `json:"degree"`
	Start  string       `json:"start"`
	End    string       `json:"end"`
	Note   string       `json:"note"`
	Items  []renderItem `json:"items"`
}

type renderData struct {
	Name      string        `json:"name"`
	Intent    string        `json:"intent"`
	Phone     string        `json:"phone"`
	Email     string        `json:"email"`
	GitHub    string        `json:"github"`
	Education []renderEntry `json:"education"`
	Work      []renderEntry `json:"work"`
	Projects  []renderEntry `json:"projects"`
	Awards    []renderEntry `json:"awards"`
	Skills    []renderItem  `json:"skills"`
	Summary   []renderItem  `json:"summary"`
}

func prepare(document Resume) (renderData, []Field) {
	var fields []Field
	field := func(path, value, itemID string) string {
		value = CleanText(value)
		if strings.TrimSpace(value) != "" {
			fields = append(fields, Field{Path: path, Text: value, ItemID: itemID})
		}
		return value
	}
	items := func(path string, source []Item) []renderItem {
		output := make([]renderItem, 0, len(source))
		for index, item := range source {
			id := url.PathEscape(CleanText(item.ID))
			linkPrefix := ""
			if id != "" {
				linkPrefix = "cv://item/" + id + "/"
			}
			segment := 0
			var whole strings.Builder
			parts := make([]renderPart, 0, len(item.Parts))
			unclaimed := false
			for _, part := range item.Parts {
				value := CleanText(part.Text)
				whole.WriteString(value)
				uri := ""
				if strings.TrimSpace(value) != "" {
					switch {
					case CleanText(part.ClaimID) != "":
						uri = "cv://claim/" + url.PathEscape(CleanText(part.ClaimID))
					case linkPrefix != "":
						uri = fmt.Sprintf("%s%d", linkPrefix, segment)
						segment++
						unclaimed = true
					}
				}
				parts = append(parts, renderPart{Text: value, URI: uri})
			}
			if strings.TrimSpace(whole.String()) == "" {
				continue
			}
			field(fmt.Sprintf("%s[%d]", path, index), whole.String(), item.ID)
			rendered := renderItem{Parts: parts}
			if !unclaimed && linkPrefix != "" {
				rendered.MarkerURI = linkPrefix + "0"
			}
			output = append(output, rendered)
		}
		return output
	}
	entries := func(path string, source []Entry) []renderEntry {
		output := make([]renderEntry, 0, len(source))
		for index, entry := range source {
			prefix := fmt.Sprintf("%s[%d]", path, index)
			output = append(output, renderEntry{
				Title:  field(prefix+".title", entry.Title, ""),
				Detail: field(prefix+".detail", entry.Detail, ""),
				Degree: field(prefix+".degree", entry.Degree, ""),
				Start:  field(prefix+".start", entry.Start, ""),
				End:    field(prefix+".end", entry.End, ""),
				Note:   field(prefix+".note", entry.Note, ""),
				Items:  items(prefix+".items", entry.Items),
			})
		}
		return output
	}

	data := renderData{
		Name:      field("name", document.Name, ""),
		Intent:    field("intent", document.Intent, ""),
		Phone:     field("phone", document.Phone, ""),
		Email:     field("email", document.Email, ""),
		GitHub:    field("github", document.GitHub, ""),
		Education: entries("education", document.Education),
		Work:      entries("work", document.Work),
		Projects:  entries("projects", document.Projects),
		Awards:    entries("awards", document.Awards),
		Skills:    items("skills", document.Skills),
		Summary:   items("summary", document.Summary),
	}
	return data, fields
}

func (document Resume) Fields() []Field {
	_, fields := prepare(document)
	return fields
}
