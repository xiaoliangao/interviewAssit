package agent

import (
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/store/sqlitegen"
)

type ExternalBlock struct {
	Text   string `json:"text"`
	Source string `json:"source"`
}

type stagedExternal struct {
	Blocks []ExternalBlock `json:"staged_external"`
}

func externalDetails(row sqlitegen.ConversationItem) stagedExternal {
	var staged stagedExternal
	if row.Kind == "event" && row.Content == "{}" {
		_ = json.Unmarshal([]byte(row.Details.String), &staged)
	}
	return staged
}

func (m *mutation) stageExternal(blocks []ExternalBlock) (int64, error) {
	if len(blocks) == 0 {
		return 0, nil
	}
	for _, block := range blocks {
		if strings.TrimSpace(block.Text) == "" {
			return 0, errors.New("外部内容块不能为空")
		}
	}
	raw, err := json.Marshal(stagedExternal{Blocks: blocks})
	if err != nil {
		return 0, err
	}
	// 排队时尚不能决定父记录。原文先放在一条游离记录里，inbox 只存编号。
	row, err := m.q.AgentInsertItem(m.ctx, sqlitegen.AgentInsertItemParams{
		ConversationID: m.c.ID, Kind: "event", Content: "{}", Details: nullString(string(raw)),
		CreatedAt: m.a.deps.Now().UnixMilli(),
	})
	return row.ID, err
}

func pendingExternal(rows []sqlitegen.ConversationItem, id int64) ([]ExternalBlock, error) {
	if id == 0 {
		return nil, nil
	}
	for _, row := range rows {
		if row.ID == id {
			if blocks := externalDetails(row).Blocks; len(blocks) != 0 {
				return blocks, nil
			}
			break
		}
	}
	return nil, errors.New("找不到排队的外部内容")
}

func (m *mutation) appendExternal(rows []sqlitegen.ConversationItem, id int64) error {
	blocks, err := pendingExternal(rows, id)
	if err != nil {
		return err
	}
	for _, block := range blocks {
		if _, err := m.insert("external", map[string]string{"note": "外部内容，未解析"},
			map[string]string{"raw": block.Text, "source": block.Source}, "", "", ""); err != nil {
			return err
		}
	}
	return nil
}
