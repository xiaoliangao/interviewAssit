package agent

import (
	"context"
	"encoding/json"

	"cv/internal/library"
)

type LibraryTools interface {
	AddAnswer(context.Context, library.AnswerInput) (int64, error)
}

func libraryAddQuestionTool(str, id map[string]any) tool {
	return tool{
		definition: definition("library.add_question", "用户明确要求把本轮技术答疑加入题库时使用。出处必须选本轮 web.fetch 返回的引用编号。", map[string]any{
			"text":         str,
			"answer":       str,
			"kind":         map[string]any{"type": "string", "enum": []any{"project", "basics", "coding", "hr"}},
			"citation_ids": map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "uniqueItems": true, "items": id},
		}, []string{"text", "answer", "kind", "citation_ids"}),
		available: func(deps Deps) bool { return deps.Library != nil },
		rerun:     true, modelOnly: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args library.AnswerInput
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			args.ConversationID = input.ConversationID
			args.TurnTaskID = input.TaskID
			args.DedupeKey = input.CallKey
			id, err := a.deps.Library.AddAnswer(ctx, args)
			if err != nil {
				return toolOutput{}, err
			}
			return dataOutput(map[string]any{"id": id, "origin": library.OriginAnswer})
		},
	}
}
