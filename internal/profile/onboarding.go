package profile

import (
	"context"
	"strings"

	"cv/internal/llm"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const onboardingDismissedKey = "profile.onboarding_dismissed"

type OnboardingState struct {
	Model      bool `json:"model"`
	Experience bool `json:"experience"`
	Target     bool `json:"target"`
	Dismissed  bool `json:"dismissed"`
}

func (s *Service) Onboarding(ctx context.Context) (OnboardingState, error) {
	var state OnboardingState
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		// 与 llmcall 的模型设置共用这一键：选了主模型就算配好（旧版只配了三档的也算）。
		var routing llm.Routing
		if err := setting(ctx, q, "models.routing", &routing); err != nil {
			return err
		}
		main := routing.Main
		if main == (llm.ModelRef{}) {
			main = routing.LegacyMain()
		}
		state.Model = modelConfigured(main)
		var err error
		state.Experience, err = q.ProfileHasConfirmedClaim(ctx)
		if err != nil {
			return err
		}
		state.Target, err = q.ProfileHasTarget(ctx)
		if err != nil {
			return err
		}
		return setting(ctx, q, onboardingDismissedKey, &state.Dismissed)
	})
	return state, err
}

func modelConfigured(model llm.ModelRef) bool {
	return strings.TrimSpace(model.Provider) != "" && strings.TrimSpace(model.Model) != ""
}

func (s *Service) DismissOnboarding(ctx context.Context) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		_, err := q.PutSetting(ctx, sqlitegen.PutSettingParams{
			Key: onboardingDismissedKey, Value: "true", UpdatedAt: s.now().UnixMilli(),
		})
		return []store.Change{{Table: "settings"}}, err
	})
}
