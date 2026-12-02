package voice

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

var workspacePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$`)

type BailianConfig struct {
	APIKey      string `json:"api_key"`
	WorkspaceID string `json:"workspace_id"`
}

func (s *Service) bailian() (BailianConfig, error) {
	reader := s.deps.Secrets
	if reader == nil {
		path := s.config.SecretsPath
		if path == "" && s.config.DataDir != "" {
			path = filepath.Join(s.config.DataDir, "secrets.json")
		}
		reader = secretPath(path)
	}
	return readBailian(reader)
}

// LoadBailian 供录音导入和命令行共用实时语音的密钥校验。
func LoadBailian(path string) (BailianConfig, error) {
	return readBailian(secretPath(path))
}

func readBailian(reader SecretReader) (BailianConfig, error) {
	all, err := reader.Read()
	if err != nil {
		return BailianConfig{}, errors.New("无法读取百炼语音密钥")
	}
	var config BailianConfig
	if json.Unmarshal(all["bailian"], &config) != nil ||
		strings.TrimSpace(config.APIKey) == "" || strings.ContainsAny(config.APIKey, "\r\n") ||
		!workspacePattern.MatchString(config.WorkspaceID) {
		return BailianConfig{}, errors.New("百炼语音密钥或业务空间无效")
	}
	return config, nil
}

type secretPath string

func (path secretPath) Read() (map[string]json.RawMessage, error) {
	info, err := os.Lstat(string(path))
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 ||
		(runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		return nil, errors.New("secrets.json 须为权限 0600 的普通文件")
	}
	raw, err := os.ReadFile(string(path))
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	err = json.Unmarshal(raw, &fields)
	return fields, err
}

// CheckBailian 检查要存进 secrets.json 的百炼语音凭据格式（设置 · 模型 保存前用，不联网校验）。
func CheckBailian(apiKey, workspaceID string) error {
	if apiKey == "" || len(apiKey) > 512 || strings.ContainsAny(apiKey, " \t\r\n") {
		return errors.New("这不像一个百炼 API Key")
	}
	if !workspacePattern.MatchString(workspaceID) {
		return errors.New("业务空间 ID 只含字母、数字和连字符")
	}
	return nil
}
