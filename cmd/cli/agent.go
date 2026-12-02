package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"cv/internal/agent/agentapi"
)

func agentCommand(args []string) (string, json.RawMessage, error) {
	if len(args) >= 2 && args[0] == "agent" && args[1] == "show" {
		if len(args) == 3 || (len(args) == 4 && args[3] == "--json") {
			id, err := strconv.ParseInt(args[2], 10, 64)
			if err == nil && id > 0 {
				raw, err := json.Marshal(map[string]int64{"id": id})
				return "agent.show", raw, err
			}
		}
		return "", nil, errors.New("用法：cv agent show <对话编号>")
	}
	names := agentapi.ToolNames()
	if len(args) >= 2 {
		name := args[0] + "." + args[1]
		if slices.Contains(names, name) {
			input := agentapi.ToolRequest{Args: json.RawMessage("{}")}
			var hasArgs bool
			for i := 2; i < len(args); i++ {
				switch args[i] {
				case "--json":
				case "--conversation":
					i++
					if i >= len(args) || input.ConversationID != 0 {
						return "", nil, errors.New("--conversation 需要一个对话编号")
					}
					id, err := strconv.ParseInt(args[i], 10, 64)
					if err != nil || id <= 0 {
						return "", nil, errors.New("对话编号须为正整数")
					}
					input.ConversationID = id
				default:
					input.Args = json.RawMessage(args[i])
					if hasArgs || !json.Valid(input.Args) || !strings.HasPrefix(strings.TrimSpace(args[i]), "{") {
						return "", nil, errors.New("工具接受一个 JSON 对象作为参数")
					}
					hasArgs = true
				}
			}
			raw, err := json.Marshal(input)
			return name, raw, err
		}
	}
	return "", nil, fmt.Errorf("用法：cv status、cv export [--out 文件]、cv backup、cv gates test、cv rank <岗位编号>、cv logs --task <编号>、cv jobs import-csv <文件>、cv jobs list --json、cv agent show <对话编号> 或 cv <工具类别> <命令> [JSON] [--conversation <对话编号>]\n工具：%s", strings.Join(names, "、"))
}
