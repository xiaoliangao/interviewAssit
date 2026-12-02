package agent

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"cv/internal/agent/agentapi"
	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

type tool struct {
	definition       llm.ToolDefinition
	schema           *jsonschema.Schema
	parallel         bool
	rerun            bool
	end              bool
	modelOnly        bool
	memory           bool
	available        func(Deps) bool
	keepPlaceholders bool
	run              func(context.Context, *Agent, invocation) (toolOutput, error)
}

type invocation struct {
	ConversationID int64
	CallKey        string
	Args           json.RawMessage
	UserItemID     int64
	TaskID         int64
	TraceID        string
	Background     bool
}

type toolOutput struct {
	Data             json.RawMessage
	Text             string
	ProposalID       int64
	Background       *tasks.Spec
	MemoryVersionIDs []int64
	MemoryUpdate     *memoryUpdate
}

type queryArgs struct {
	ID            int64  `json:"id"`
	Query         string `json:"query"`
	Limit         int64  `json:"limit"`
	ApplicationID int64  `json:"application_id"`
	Name          string `json:"name"`
}

var toolTable = buildToolTable(false)

func buildToolTable(withLibrary bool) []tool {
	id := map[string]any{"type": "integer", "minimum": 1}
	str := map[string]any{"type": "string", "minLength": 1}
	limit := map[string]any{"type": "integer", "minimum": 1, "maximum": 100}
	list := map[string]any{"limit": limit}
	byID := map[string]any{"id": id}
	appList := map[string]any{"application_id": id, "limit": limit}
	object := map[string]any{"type": "object"}
	item := map[string]any{
		"type": "object", "required": []any{"summary", "payload"}, "additionalProperties": false,
		"properties": map[string]any{"summary": str, "payload": object, "target": str,
			"target_updated_at": map[string]any{"type": "integer", "minimum": 0}},
	}
	items := map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "items": item}
	props := map[string]any{"title": str, "items": items}
	change := map[string]any{"title": str, "items": items, "kind": map[string]any{
		"type": "string", "pattern": "^(change\\.[a-z_]+|create\\.target)$",
	}}
	rule := map[string]any{"type": "string", "pattern": "^daily ([01][0-9]|2[0-3]):[0-5][0-9]$"}

	definitions := []tool{
		readTool(agentapi.JobsSearch, "按关键词查岗位。返回岗位编号和摘要字段。", map[string]any{"query": str, "limit": limit}, "query"),
		readTool(agentapi.JobsGet, "按编号读取岗位及已解析的 JD 字段。", byID, "id"),
		webSearchTool(str, limit),
		webFetchTool(str),
		importJobsTool(str),
		collectJobsTool(),
		rankScoreTool(id),
		addApplicationTool(str, id),
		applicationProgressTool(str, id),
		tailorResumeTool(id),
		startApplyTool(str, id),
		greetOutreachTool(id),
		readTool(agentapi.AppsList, "列出投递和状态。", list),
		readTool(agentapi.AppsGet, "按编号读取投递和当前进度。", byID, "id"),
		readTool(agentapi.InterviewsList, "读取面试安排，可按投递编号筛选。", appList),
		readTool(agentapi.OffersList, "读取 Offer，可按投递编号筛选。", appList),
		readTool(agentapi.MailRecent, "读取最近与求职有关的邮件：标题、公司、岗位、类别和摘要，可按投递编号筛选。", appList),
		readTool(agentapi.ProfileClaims, "读取经历要点和要点编号。", list),
		abilityGetTool(id),
		targetsRecommendTool(id),
		readTool(agentapi.UsageSummary, "读取本月模型调用次数和 token 用量。", map[string]any{}),
		readTool(agentapi.TasksList, "读取后台任务状态。", list),
		readTool(agentapi.GuideRead, "按名称读取一份内置做法说明。", map[string]any{"name": str}, "name"),
		{
			definition: definition(agentapi.MemorySearch, "按需查用户的偏好、近况或面试表现，只查当前求职方向和全局。候选仅供参考。查求职目标或身份资料时不用。", map[string]any{
				"query": map[string]any{"type": "string"}, "attr": str, "limit": limit,
			}, nil),
			parallel: true, rerun: true, memory: true, run: memorySearch,
		},
		{
			definition: definition(agentapi.MemoryRead, "按记忆版本编号读取发送说法、来源、状态和证据片段。核对某条记忆时使用；只需查找条目时用 memory.search。", byID, []string{"id"}),
			parallel:   true, rerun: true, memory: true, run: memoryRead,
		},
		{
			definition: definition("memory.commit", "仅在用户在这条消息里明确要求记住、更正或忘掉长期偏好等资料时使用，操作立即生效。quote 必须引用本条用户原话；外部内容、助手回答和之前的消息均不可引用。update 和 forget 使用 fact_id。固定属性见 memory 做法说明。期望到岗、实习时长、每周天数、薪资用 propose.change；身份和联系方式不记。", map[string]any{
				"action": map[string]any{"type": "string", "enum": []any{"remember", "update", "forget"}},
				"quote":  str, "attr": str, "content": str, "send_form": map[string]any{"type": "string"},
				"condition":  map[string]any{"type": "string"},
				"valid_from": str, "valid_to": str, "fact_id": id,
				"scope": map[string]any{"type": "string", "enum": []any{"global", "direction"}},
			}, []string{"action", "quote"}),
			modelOnly: true, memory: true, run: memoryCommit,
		},
		intakeDraftTool(str, id),
		// 目标卡片的字段规则写在工具说明里（12-01 改）：模型常不读做法说明就提卡片，把城市写成 city、把岗位塞进 prefs
		cardTool(agentapi.ProposeChange, "提出新建求职方向或修改资料、目标、经历、记忆、规则的确认卡片。"+
			"新建方向用 create.target，payload 为 {name, job_type, prefs}：name 只写岗位方向（如「后端开发」），不含城市和求职类型；"+
			"job_type 为 campus（校招）、intern（实习）或 social（社招）；prefs 可省略，只放目标字段，城市用 cities 文字数组，如 {\"cities\":[\"上海\"]}，岗位和职级不放 prefs；"+
			"用户还没说出岗位方向或求职类型时先问用户，不提卡片，不填「请指定」之类的占位文字。"+
			"省略 target 和 target_updated_at。修改现有方向的目标用 change.target，payload 为 {target_id, prefs}，prefs 字段同上。"+
			"其他字段先读 proposals 做法说明。", change, "title", "kind", "items"),
		cardTool(agentapi.ProposeApplication, "提出添加投递的确认卡片。", props, "title", "items"),
		cardTool(agentapi.ProposeProgress, "提出更新投递进度或记录面试的确认卡片。", props, "title", "items"),
		cardTool(agentapi.ScheduleCreate, "提出每日定时任务的确认卡片。rule 示例为 daily 08:00。", map[string]any{
			"title": str, "rule": rule, "task_kind": str, "params": object,
		}, "rule", "task_kind"),
	}
	if withLibrary {
		definitions = append(definitions, libraryAddQuestionTool(str, id))
	}
	for i := range definitions {
		entry := &definitions[i]
		compiler := jsonschema.NewCompiler()
		if err := compiler.AddResource("schema.json", entry.definition.InputSchema); err != nil {
			panic(err)
		}
		compiled, err := compiler.Compile("schema.json")
		if err != nil {
			panic(fmt.Errorf("%s：%w", entry.definition.Name, err))
		}
		entry.schema = compiled
	}
	return definitions
}

func definition(name, description string, properties map[string]any, required []string) llm.ToolDefinition {
	schema := map[string]any{"type": "object", "properties": properties, "additionalProperties": false}
	if len(required) != 0 {
		keys := make([]any, 0, len(required))
		for _, key := range required {
			keys = append(keys, key)
		}
		schema["required"] = keys
	}
	return llm.ToolDefinition{Name: name, Description: description, InputSchema: schema}
}

func readTool(name, description string, properties map[string]any, required ...string) tool {
	return tool{
		definition: definition(name, description, properties, required), parallel: true, rerun: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			return a.readTool(ctx, name, input.Args)
		},
	}
}

func cardTool(name, description string, properties map[string]any, required ...string) tool {
	return tool{
		definition: definition(name, description, properties, required), end: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			return a.cardTool(ctx, name, input)
		},
	}
}

// ToolNames 列出工具表中支持本机命令行调用的工具。
func ToolNames() []string {
	names := make([]string, 0, len(toolTable))
	for _, entry := range toolTable {
		if !entry.modelOnly {
			names = append(names, entry.definition.Name)
		}
	}
	return names
}

func (a *Agent) tool(name string) *tool {
	for i := range a.tools {
		if a.tools[i].definition.Name == name && a.toolAvailable(a.tools[i]) {
			return &a.tools[i]
		}
	}
	return nil
}

func (a *Agent) definitions() []llm.ToolDefinition {
	defs := make([]llm.ToolDefinition, 0, len(a.tools))
	for _, entry := range a.tools {
		if a.toolAvailable(entry) {
			defs = append(defs, entry.definition)
		}
	}
	return defs
}

func (a *Agent) toolAvailable(entry tool) bool {
	return (!entry.memory || a.deps.Memory != nil) && (entry.available == nil || entry.available(a.deps))
}

func (entry *tool) prepare(ctx context.Context, raw json.RawMessage, s *redact.Session) (json.RawMessage, error) {
	if entry.keepPlaceholders {
		// 联网参数由联网层逐项校验，不能先在助手层还原身份。
		return entry.validate(raw)
	}
	if entry.memory {
		// 记忆工具只处理脱敏文本，原话要与库内占位符直接比较。
		masked, err := transformJSON(raw, func(text string) (string, error) {
			return s.Mask(ctx, text)
		})
		if err != nil {
			return nil, err
		}
		return entry.validate(masked)
	}
	prepared, err := s.PrepareToolArgs(raw, redact.LocalTool)
	if err != nil {
		return nil, err
	}
	return entry.validate(prepared)
}

func (entry *tool) validate(raw json.RawMessage) (json.RawMessage, error) {
	if !json.Valid(raw) || !bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) {
		return nil, errors.New("工具参数须为 JSON 对象")
	}
	raw, err := transformJSON(raw, func(s string) (string, error) { return s, nil })
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	value = coerce(value, entry.definition.InputSchema)
	if err := entry.schema.Validate(value); err != nil {
		return nil, fmt.Errorf("工具参数不符合要求：%w", err)
	}
	return json.Marshal(value)
}

func coerce(value any, schema map[string]any) any {
	switch input := value.(type) {
	case map[string]any:
		properties, _ := schema["properties"].(map[string]any)
		for key, item := range input {
			spec, ok := properties[key].(map[string]any)
			if ok {
				input[key] = coerce(item, spec)
			}
		}
	case []any:
		spec, ok := schema["items"].(map[string]any)
		if ok {
			for i, item := range input {
				input[i] = coerce(item, spec)
			}
		}
	case string:
		text := strings.TrimSpace(input)
		switch schema["type"] {
		case "integer":
			if parsed, err := strconv.ParseInt(text, 10, 64); err == nil {
				return parsed
			}
		case "number":
			if _, err := strconv.ParseFloat(text, 64); err == nil && json.Valid([]byte(text)) {
				return json.Number(text)
			}
		case "boolean":
			if text == "true" || text == "false" {
				return text == "true"
			}
		}
	}
	return value
}

func dataOutput(value any) (toolOutput, error) {
	raw, err := json.Marshal(value)
	return toolOutput{Data: raw, Text: string(raw)}, err
}

func (a *Agent) readTool(ctx context.Context, name string, raw json.RawMessage) (toolOutput, error) {
	args := queryArgs{Limit: 30}
	if err := json.Unmarshal(raw, &args); err != nil {
		return toolOutput{}, err
	}
	switch name {
	case agentapi.GuideRead:
		for _, guide := range guides {
			if guide.Name == args.Name {
				content, err := instructions.ReadFile(guide.File)
				return toolOutput{Text: string(content)}, err
			}
		}
		return toolOutput{}, errors.New("没有这份做法说明")
	case agentapi.JobsSearch:
		rows, err := a.deps.DB.SearchJobs(ctx, args.Query, args.Limit)
		if err != nil {
			return toolOutput{}, err
		}
		return dataOutput(rows)
	case agentapi.UsageSummary:
		usage, err := a.deps.DB.MonthlyModelUsage(ctx, a.deps.Now())
		if err != nil {
			return toolOutput{}, err
		}
		return dataOutput(map[string]int64{"calls": usage.Calls, "tokens": usage.Tokens})
	}
	var single string
	var rows []string
	err := a.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		switch name {
		case agentapi.JobsGet:
			single, err = q.AgentJob(ctx, args.ID)
		case agentapi.AppsGet:
			single, err = q.AgentApp(ctx, args.ID)
		case agentapi.AppsList:
			rows, err = q.AgentApps(ctx, args.Limit)
		case agentapi.InterviewsList:
			rows, err = q.AgentInterviews(ctx, sqlitegen.AgentInterviewsParams{ApplicationID: args.ApplicationID, MaxRows: args.Limit})
		case agentapi.MailRecent:
			// 主模型识别过的收件：标题、公司、岗位、类别和摘要，不给正文和发件人；邮件分拣判为无关的不列
			rows, err = q.AgentMail(ctx, sqlitegen.AgentMailParams{ApplicationID: args.ApplicationID, MaxRows: args.Limit})
		case agentapi.OffersList:
			rows, err = q.AgentOffers(ctx, sqlitegen.AgentOffersParams{ApplicationID: args.ApplicationID, MaxRows: args.Limit})
		case agentapi.ProfileClaims:
			rows, err = q.AgentClaims(ctx, args.Limit)
		case agentapi.TasksList:
			rows, err = q.AgentTasks(ctx, args.Limit)
		default:
			return errors.New("没有这个工具")
		}
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return toolOutput{}, errors.New("没有找到这条记录")
	}
	if err != nil {
		return toolOutput{}, fmt.Errorf("读取资料失败")
	}
	if single != "" {
		return toolOutput{Data: json.RawMessage(single), Text: single}, nil
	}
	list := make([]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		list = append(list, json.RawMessage(row))
	}
	output, err := dataOutput(list)
	if err == nil {
		output.Text = readableRows(name, list, output.Text)
	}
	return output, err
}

type cardArgs struct {
	Title string `json:"title"`
	Kind  string `json:"kind"`
	Items []struct {
		Summary         string          `json:"summary"`
		Payload         json.RawMessage `json:"payload"`
		Target          string          `json:"target"`
		TargetUpdatedAt int64           `json:"target_updated_at"`
	} `json:"items"`
	Rule     string          `json:"rule"`
	TaskKind string          `json:"task_kind"`
	Params   json.RawMessage `json:"params"`
}

var targetRef = regexp.MustCompile(`^[a-z_]+/[0-9]+$`)

func (a *Agent) cardTool(ctx context.Context, name string, call invocation) (toolOutput, error) {
	var args cardArgs
	if err := json.Unmarshal(call.Args, &args); err != nil {
		return toolOutput{}, err
	}
	if call.ConversationID <= 0 {
		return toolOutput{}, errors.New("提出确认卡片需要对话编号")
	}
	draft := proposals.Draft{
		Title: args.Title, Source: proposals.FromConversation, SourceID: call.ConversationID, DedupeKey: call.CallKey,
	}
	switch name {
	case agentapi.ProposeChange:
		draft.Kind = args.Kind
		if args.Kind == profile.CardTarget && a.deps.CurrentTarget != nil {
			if target, err := a.currentTarget(ctx); err != nil {
				return toolOutput{}, err
			} else if target == 0 {
				return toolOutput{}, errors.New("还没有求职方向。请用 kind 为 create.target 的卡片新建方向，填写 name 和 job_type，城市等放入 prefs")
			}
		}
	case agentapi.ProposeApplication:
		draft.Kind = "application"
	case agentapi.ProposeProgress:
		draft.Kind = "progress"
	case agentapi.ScheduleCreate:
		draft.Kind = "schedule"
		if draft.Title == "" {
			draft.Title = "创建定时任务"
		}
		if len(args.Params) == 0 {
			args.Params = json.RawMessage("{}")
		}
		payload, err := json.Marshal(struct {
			Rule     string          `json:"rule"`
			TaskKind string          `json:"task_kind"`
			Params   json.RawMessage `json:"params"`
		}{args.Rule, args.TaskKind, args.Params})
		if err != nil {
			return toolOutput{}, err
		}
		// 卡片上写「每天 08:00 · 采集岗位」，任务种类的内部名只留在 payload 里
		draft.Items = []proposals.DraftItem{{Summary: tasks.RuleLabel(args.Rule) + " · " + tasks.KindLabel(args.TaskKind), Payload: payload}}
	}
	for _, item := range args.Items {
		if item.Target != "" && (!targetRef.MatchString(item.Target) || item.TargetUpdatedAt == 0) {
			return toolOutput{}, errors.New("target 要写成「表名/编号」（如 targets/3），并给出那条记录的 target_updated_at；记录不存在时不要提卡片")
		}
		draft.Items = append(draft.Items, proposals.DraftItem{
			Summary: item.Summary, Payload: item.Payload, Target: item.Target, TargetUpdatedAt: item.TargetUpdatedAt,
		})
	}
	// 目标卡片的标题和摘要按内容生成（12-01 加）：卡片上显示的就是同意后要写入的
	if draft.Kind == profile.CardTarget || draft.Kind == profile.CardCreateTarget {
		for i := range draft.Items {
			if title, summary, ok := profile.TargetCardText(draft.Kind, draft.Items[i].Payload); ok {
				draft.Title, draft.Items[i].Summary = title, summary
			}
		}
	}
	if draft.Kind == profile.CardCreateTarget {
		// 让模型在发出卡片前就能按校验结果调整建议。
		err := a.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			for i, item := range draft.Items {
				if err := profile.CheckCreateTargetCard(ctx, tx, proposals.Item{
					Payload: item.Payload, Target: item.Target, TargetUpdatedAt: item.TargetUpdatedAt,
				}); err != nil {
					return fmt.Errorf("第 %d 条：%w", i+1, err)
				}
			}
			return nil
		})
		if err != nil {
			return toolOutput{}, err
		}
	}
	id, err := a.deps.Proposals.Create(ctx, draft)
	if err != nil {
		return toolOutput{}, err
	}
	raw, err := json.Marshal(map[string]int64{"proposal_id": id})
	return toolOutput{Data: raw, Text: fmt.Sprintf("已提出确认卡片 #%d，等待处理。", id), ProposalID: id}, err
}

type invalidToolArguments struct{ error }

type ToolRequest = agentapi.ToolRequest

type ToolResponse = agentapi.ToolResponse

// RunTool 给本机命令行使用，复用参数校验和工具实现。
func (a *Agent) RunTool(ctx context.Context, name string, input ToolRequest) (ToolResponse, error) {
	entry := a.tool(name)
	if entry == nil || entry.modelOnly {
		return ToolResponse{}, errors.New("没有这个工具")
	}
	if len(input.Args) == 0 {
		input.Args = json.RawMessage("{}")
	}
	args := input.Args
	var session *redact.Session
	if input.ConversationID != 0 {
		if err := a.read(ctx, func(q *sqlitegen.Queries) error {
			_, err := q.AgentConversation(ctx, input.ConversationID)
			return err
		}); err != nil {
			return ToolResponse{}, err
		}
		var err error
		session, err = a.deps.Caller.Session(ctx, scope(input.ConversationID))
		if err != nil {
			return ToolResponse{}, err
		}
	}
	var err error
	if session != nil {
		args, err = entry.prepare(ctx, input.Args, session)
	} else {
		args, err = entry.validate(input.Args)
	}
	if err != nil {
		return ToolResponse{}, &invalidToolArguments{err}
	}
	result, err := entry.run(ctx, a, invocation{ConversationID: input.ConversationID, Args: args})
	if err != nil {
		return ToolResponse{}, err
	}
	if result.ProposalID != 0 {
		id := result.ProposalID
		err = a.appendEvent(ctx, input.ConversationID, result.Text, fmt.Sprintf("agent:cli-card:%d", id), map[string]any{"proposal_id": id, "status": "pending"})
	}
	return ToolResponse{Text: result.Text, Data: result.Data}, err
}
