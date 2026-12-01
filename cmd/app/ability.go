package main

import (
	"context"
	"errors"
	"strings"

	"cv/internal/memory/ability"
	"cv/internal/profile/recommend"
)

type AbilityBinding struct{ c *core }

type AbilityTargetInput struct {
	TargetID int64 `json:"target_id"`
}

type AbilitySkillInput struct {
	TargetID int64 `json:"target_id"`
	SkillID  int64 `json:"skill_id"`
}

type AbilitySaveDraftInput struct {
	TargetID int64               `json:"target_id"`
	Revision *int64              `json:"revision"`
	Items    []ability.DraftItem `json:"items"`
}

type AbilityConfirmDraftInput struct {
	TargetID int64    `json:"target_id"`
	Revision *int64   `json:"revision"`
	ItemKeys []string `json:"item_keys"`
}

type AbilitySetEnabledInput struct {
	TargetID int64  `json:"target_id"`
	SkillID  int64  `json:"skill_id"`
	Revision *int64 `json:"revision"`
	Enabled  *bool  `json:"enabled"`
}

type AbilitySetEvidenceLinksInput struct {
	TargetID int64                  `json:"target_id"`
	SkillID  int64                  `json:"skill_id"`
	Revision *int64                 `json:"revision"`
	Links    []ability.EvidenceLink `json:"links"`
}

type AbilityMergeInput struct {
	TargetID      int64  `json:"target_id"`
	KeepSkillID   int64  `json:"keep_skill_id"`
	RemoveSkillID int64  `json:"remove_skill_id"`
	Revision      *int64 `json:"revision"`
}

type AbilityOpenDocumentInput struct {
	TargetID int64  `json:"target_id"`
	SkillID  int64  `json:"skill_id"`
	DocKey   string `json:"doc_key"`
}

type AbilityPracticeInput struct {
	TargetID     int64  `json:"target_id"`
	SkillID      int64  `json:"skill_id"`
	SuggestionID string `json:"suggestion_id"`
}

type AbilityBaselineInput struct {
	TargetID int64 `json:"target_id"`
	Start    bool  `json:"start"`
}

func checkAbilityTarget(targetID int64) error {
	if targetID < 0 {
		return errors.New("求职方向编号无效")
	}
	return nil
}

func checkAbilitySkill(targetID, skillID int64) error {
	if err := checkAbilityTarget(targetID); err != nil {
		return err
	}
	if skillID <= 0 {
		return errors.New("能力项编号无效")
	}
	return nil
}

func checkAbilityRevision(revision *int64) error {
	// 版本 0 是初始版本，需和未传版本区分。
	if revision == nil || *revision < 0 {
		return errors.New("请提供当前能力清单版本")
	}
	return nil
}

func (b AbilityBinding) List(ctx context.Context, in AbilityTargetInput) (ability.ListResult, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.ListResult{}, err
	}
	return b.c.Ability.List(ctx, in.TargetID)
}

func (b AbilityBinding) Detail(ctx context.Context, in AbilitySkillInput) (ability.DetailResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return ability.DetailResult{}, err
	}
	return b.c.Ability.Detail(ctx, in.TargetID, in.SkillID)
}

func (b AbilityBinding) Draft(ctx context.Context, in ability.DraftRequest) (ability.DraftResult, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.DraftResult{}, err
	}
	if in.SkillID < 0 {
		return ability.DraftResult{}, errors.New("能力项编号无效")
	}
	return b.c.Ability.Draft(ctx, in)
}

func (b AbilityBinding) GetDraft(ctx context.Context, in AbilityTargetInput) (ability.DraftView, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.DraftView{}, err
	}
	return b.c.Ability.GetDraft(ctx, in.TargetID)
}

func (b AbilityBinding) SaveDraft(ctx context.Context, in AbilitySaveDraftInput) (ability.RevisionResult, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.RevisionResult{}, err
	}
	if err := checkAbilityRevision(in.Revision); err != nil {
		return ability.RevisionResult{}, err
	}
	if in.Items == nil {
		return ability.RevisionResult{}, errors.New("请提供能力草稿条目")
	}
	return b.c.Ability.SaveDraft(ctx, ability.SaveDraftRequest{TargetID: in.TargetID, Revision: *in.Revision, Items: in.Items})
}

func (b AbilityBinding) ConfirmDraft(ctx context.Context, in AbilityConfirmDraftInput) (ability.ConfirmDraftResult, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.ConfirmDraftResult{}, err
	}
	if err := checkAbilityRevision(in.Revision); err != nil {
		return ability.ConfirmDraftResult{}, err
	}
	return b.c.Ability.ConfirmDraft(ctx, ability.ConfirmDraftRequest{TargetID: in.TargetID, Revision: *in.Revision, ItemKeys: in.ItemKeys})
}

func (b AbilityBinding) SetEnabled(ctx context.Context, in AbilitySetEnabledInput) (ability.RevisionResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return ability.RevisionResult{}, err
	}
	if err := checkAbilityRevision(in.Revision); err != nil {
		return ability.RevisionResult{}, err
	}
	if in.Enabled == nil {
		return ability.RevisionResult{}, errors.New("请指定是否启用能力项")
	}
	return b.c.Ability.SetEnabled(ctx, ability.SetEnabledRequest{
		TargetID: in.TargetID, SkillID: in.SkillID, Revision: *in.Revision, Enabled: *in.Enabled,
	})
}

func (b AbilityBinding) SetEvidenceLinks(ctx context.Context, in AbilitySetEvidenceLinksInput) (ability.RevisionResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return ability.RevisionResult{}, err
	}
	if err := checkAbilityRevision(in.Revision); err != nil {
		return ability.RevisionResult{}, err
	}
	if in.Links == nil {
		return ability.RevisionResult{}, errors.New("请提供依据关联列表")
	}
	return b.c.Ability.SetEvidenceLinks(ctx, ability.SetEvidenceLinksRequest{
		TargetID: in.TargetID, SkillID: in.SkillID, Revision: *in.Revision, Links: in.Links,
	})
}

func (b AbilityBinding) CorrectGrade(ctx context.Context, in ability.CorrectGradeRequest) (ability.CorrectGradeResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return ability.CorrectGradeResult{}, err
	}
	if in.EvalEpoch <= 0 {
		return ability.CorrectGradeResult{}, ability.ErrRevision
	}
	return b.c.Ability.CorrectGrade(ctx, in)
}

func (b AbilityBinding) Merge(ctx context.Context, in AbilityMergeInput) (ability.RevisionResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.KeepSkillID); err != nil {
		return ability.RevisionResult{}, err
	}
	if err := checkAbilitySkill(in.TargetID, in.RemoveSkillID); err != nil {
		return ability.RevisionResult{}, err
	}
	if err := checkAbilityRevision(in.Revision); err != nil {
		return ability.RevisionResult{}, err
	}
	return b.c.Ability.Merge(ctx, ability.MergeRequest{
		TargetID: in.TargetID, KeepSkillID: in.KeepSkillID, RemoveSkillID: in.RemoveSkillID, Revision: *in.Revision,
	})
}

func (b AbilityBinding) OpenDocument(ctx context.Context, in AbilityOpenDocumentInput) error {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return err
	}
	if strings.TrimSpace(in.DocKey) == "" {
		return errors.New("请提供文档编号")
	}
	address, err := b.c.Ability.ResolveDocument(ctx, in.TargetID, in.SkillID, in.DocKey)
	if err != nil {
		return err
	}
	return (JobsBinding{b.c}).OpenSource(ctx, address)
}

func (b AbilityBinding) Practice(ctx context.Context, in AbilityPracticeInput) (ability.PracticeResult, error) {
	if err := checkAbilitySkill(in.TargetID, in.SkillID); err != nil {
		return ability.PracticeResult{}, err
	}
	if strings.TrimSpace(in.SuggestionID) == "" {
		return ability.PracticeResult{}, errors.New("请提供练习建议编号")
	}
	return b.c.Ability.Practice(ctx, in.TargetID, in.SkillID, in.SuggestionID)
}

func (b AbilityBinding) Baseline(ctx context.Context, in AbilityBaselineInput) (ability.BaselineResult, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return ability.BaselineResult{}, err
	}
	return b.c.Ability.Baseline(ctx, in.TargetID, in.Start)
}

type RecommendationsBinding struct{ service *recommend.Service }

type RecommendationsGetInput struct {
	SourceTargetID int64 `json:"source_target_id"`
}

func (b RecommendationsBinding) Get(ctx context.Context, in RecommendationsGetInput) (recommend.Result, error) {
	if err := checkAbilityTarget(in.SourceTargetID); err != nil {
		return recommend.Result{}, err
	}
	return b.service.Get(ctx, in.SourceTargetID)
}

// DisabledSkill 是停用的能力项（12-01 加）：能力页「管理能力项」里列出来，可以恢复。
type DisabledSkill struct {
	SkillID int64  `json:"skill_id"`
	Name    string `json:"name"`
}

// Disabled 列出这个方向停用的能力项。List 只给启用的，没有它停用后界面上就找不回来。
func (b AbilityBinding) Disabled(ctx context.Context, in AbilityTargetInput) ([]DisabledSkill, error) {
	if err := checkAbilityTarget(in.TargetID); err != nil {
		return nil, err
	}
	skills, err := b.c.Ability.Skills(ctx, in.TargetID, true)
	if err != nil {
		return nil, err
	}
	out := []DisabledSkill{}
	for _, s := range skills {
		if s.Disabled {
			out = append(out, DisabledSkill{SkillID: s.ID, Name: s.Name})
		}
	}
	return out, nil
}
