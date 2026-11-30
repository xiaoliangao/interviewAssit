package compact

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

type recordSet map[string]map[int64]struct{}

func newRecordSet(previous *Summary) recordSet {
	records := make(recordSet)
	if previous != nil {
		for category, ids := range previous.Records {
			for _, id := range ids {
				records.add(category, id)
			}
		}
	}
	return records
}

func (records recordSet) add(category string, id int64) {
	if records[category] == nil {
		records[category] = make(map[int64]struct{})
	}
	records[category][id] = struct{}{}
}

func (records recordSet) sortedIDs() map[string][]int64 {
	result := make(map[string][]int64, len(records))
	for category, set := range records {
		ids := make([]int64, 0, len(set))
		for id := range set {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		result[category] = ids
	}
	return result
}

func toolCategory(name string, result bool) string {
	switch name {
	case "jobs.search", "jobs.get", "jobs.import":
		return "jobs"
	case "apps.list", "apps.get", "applications.list", "applications.get":
		return "applications"
	case "resume.tailor":
		if result {
			return "resume_versions"
		}
	}
	if result && (strings.HasPrefix(name, "propose.") || name == "schedule.create") {
		return "proposals"
	}
	return ""
}

func recordCategory(field string) string {
	switch strings.ToLower(field) {
	case "jobs", "job", "job_id", "job_ids", "岗位":
		return "jobs"
	case "apps", "app", "app_id", "app_ids", "applications", "application", "application_id", "application_ids", "投递":
		return "applications"
	case "proposals", "proposal", "proposal_id", "proposal_ids", "卡片":
		return "proposals"
	case "resume_versions", "resume_version", "resume_version_id", "resume_version_ids",
		"resume_drafts", "resume_draft", "resume_draft_id", "resume_draft_ids", "简历草稿":
		return "resume_versions"
	}
	return ""
}

func (records recordSet) addJSON(raw, category string) bool {
	value, err := jsonschema.UnmarshalJSON(strings.NewReader(raw))
	if err != nil {
		return false
	}
	records.walk(value, category)
	return true
}

func (records recordSet) addResult(text, category string) {
	if records.addJSON(text, category) {
		return
	}
	// 助手保存列表时可能已截断 JSON，保留其中仍能完整读出的行。
	if strings.HasPrefix(strings.TrimSpace(text), "[") {
		decoder := json.NewDecoder(strings.NewReader(text))
		decoder.UseNumber()
		_, err := decoder.Token()
		readRow := false
		for err == nil && decoder.More() {
			var row any
			if err = decoder.Decode(&row); err == nil {
				records.walk(row, category)
				readRow = true
			}
		}
		if readRow {
			return
		}
	}
	records.addLabels(text)
}

func (records recordSet) walk(value any, category string) {
	switch item := value.(type) {
	case map[string]any:
		for key, child := range item {
			if target, ok := child.(string); key == "target" && ok {
				table, id, _ := strings.Cut(target, "/")
				if refCategory := recordCategory(table); refCategory != "" {
					records.addID(refCategory, id)
				}
			}
			childCategory := recordCategory(key)
			switch key {
			case "id", "ids", "result", "results", "item", "items", "data", "rows":
				childCategory = category
			}
			records.walk(child, childCategory)
		}
	case []any:
		for _, child := range item {
			records.walk(child, category)
		}
	case json.Number:
		records.addID(category, string(item))
	case string:
		records.addID(category, strings.TrimSpace(item))
	}
}

func (records recordSet) addID(category, digits string) {
	if category == "" {
		return
	}
	if id, err := strconv.ParseInt(digits, 10, 64); err == nil && id > 0 {
		records.add(category, id)
	}
}

var (
	recordLabels = regexp.MustCompile(`(岗位|投递|卡片|简历草稿|\b(?i:jobs?|apps?|applications?|proposals?)\b)\s*[：:]?\s*([#＃]\s*[0-9]+(?:\s*[,，、]\s*[#＃]\s*[0-9]+)*)`)
	recordDigits = regexp.MustCompile(`[0-9]+`)
)

func (records recordSet) addLabels(text string) {
	for _, match := range recordLabels.FindAllStringSubmatch(text, -1) {
		category := recordCategory(match[1])
		for _, digits := range recordDigits.FindAllString(match[2], -1) {
			records.addID(category, digits)
		}
	}
}

func recordsMarkdown(records map[string][]int64) string {
	labels := map[string]string{
		"jobs": "读过的岗位", "applications": "涉及的投递", "proposals": "涉及的卡片", "resume_versions": "简历草稿",
	}
	categories := make([]string, 0, len(records))
	for category := range records {
		categories = append(categories, category)
	}
	slices.Sort(categories)
	var text strings.Builder
	text.WriteString("\n\n<records>\n")
	for _, category := range categories {
		label := labels[category]
		if label == "" {
			label = category
		}
		ids := records[category]
		fmt.Fprintf(&text, "%s：#%d", label, ids[0])
		for _, id := range ids[1:] {
			fmt.Fprintf(&text, "、#%d", id)
		}
		text.WriteByte('\n')
	}
	text.WriteString("</records>")
	return text.String()
}
