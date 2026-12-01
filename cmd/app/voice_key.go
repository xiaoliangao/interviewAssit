package main

// 设置 · 模型 · 百炼语音：实时语音模拟面试用的百炼 API Key 和业务空间 ID。
// 存在 0600 的 secrets.json 的 bailian 一节（{"bailian":{"api_key","workspace_id"}}，internal/voice 读的就是这一节）；
// 不进数据库和日志，保存时不联网校验。

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/voice"
)

const bailianSection = "bailian"

type VoiceKeyStatus struct {
	Configured bool   `json:"configured"`
	KeyHint    string `json:"key_hint"`
}

func (Voice) KeyStatus(context.Context) (VoiceKeyStatus, error) {
	fields, err := appCore.Secrets.Read()
	if err != nil {
		return VoiceKeyStatus{}, errors.New("读不到本机密钥文件")
	}
	var section struct {
		Key       string `json:"api_key"`
		Workspace string `json:"workspace_id"`
	}
	if raw := fields[bailianSection]; len(raw) == 0 || json.Unmarshal(raw, &section) != nil ||
		voice.CheckBailian(section.Key, section.Workspace) != nil {
		return VoiceKeyStatus{}, nil
	}
	hint := "••••"
	if len(section.Key) > 4 {
		hint += section.Key[len(section.Key)-4:]
	}
	return VoiceKeyStatus{Configured: true, KeyHint: hint}, nil
}

func (v Voice) SaveKey(ctx context.Context, apiKey, workspaceID string) (VoiceKeyStatus, error) {
	apiKey, workspaceID = strings.TrimSpace(apiKey), strings.TrimSpace(workspaceID)
	if err := voice.CheckBailian(apiKey, workspaceID); err != nil {
		return VoiceKeyStatus{}, err
	}
	if err := appCore.Secrets.Update(func(fields map[string]json.RawMessage) error {
		// 保留这一节里别的字段（第 1 步测延迟时写过的配置）
		section := map[string]json.RawMessage{}
		if raw := fields[bailianSection]; len(raw) != 0 && json.Unmarshal(raw, &section) != nil {
			section = map[string]json.RawMessage{}
		}
		section["api_key"], _ = json.Marshal(apiKey)
		section["workspace_id"], _ = json.Marshal(workspaceID)
		raw, err := json.Marshal(section)
		fields[bailianSection] = raw
		return err
	}); err != nil {
		return VoiceKeyStatus{}, errors.New("无法保存百炼语音密钥")
	}
	return v.KeyStatus(ctx)
}

func (Voice) RemoveKey(context.Context) error {
	if err := appCore.Secrets.Update(func(fields map[string]json.RawMessage) error {
		delete(fields, bailianSection)
		return nil
	}); err != nil {
		return errors.New("无法删除本机的百炼语音密钥")
	}
	return nil
}
