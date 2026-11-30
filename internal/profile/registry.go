package profile

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"unicode/utf8"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const educationSlots = 10

type RegistryEntry struct {
	RegistryField
	Set       bool   `json:"set"`
	Display   string `json:"display"`
	UpdatedAt *int64 `json:"updated_at"`
}

func educationKey(pattern string, index int) string {
	return strings.Replace(pattern, "[]", fmt.Sprintf("[%d]", index), 1)
}

func registryField(key string) (field RegistryField, index int, ok bool) {
	pattern := key
	index = -1
	if suffix, education := strings.CutPrefix(key, "edu["); education {
		if len(suffix) < 4 || suffix[0] < '0' || suffix[0] > '9' || suffix[1:3] != "]." {
			return RegistryField{}, -1, false
		}
		pattern, index = "edu[]"+suffix[2:], int(suffix[0]-'0')
	}
	for _, field := range RegistryFields {
		if field.Key == pattern && (index >= 0) == strings.HasPrefix(field.Key, "edu[]") {
			field.Key = key
			return field, index, true
		}
	}
	return RegistryField{}, -1, false
}

func registryValue(key, text string) (string, error) {
	if _, _, ok := registryField(key); !ok {
		return "", errors.New("登记字段未定义")
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return "", errors.New("登记值不能为空")
	}
	switch key {
	case "profile.phone":
		if phoneDigits(text) == "" {
			return "", errors.New("手机号码格式无效")
		}
	case "profile.email":
		if !validEmail(text) {
			return "", errors.New("邮箱格式无效")
		}
	}
	return text, nil
}

var stripPhoneFormatting = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "")

func phoneDigits(text string) string {
	digits := stripPhoneFormatting.Replace(text)
	if len(digits) == 14 {
		digits = strings.TrimPrefix(digits, "+86")
	} else if len(digits) == 13 {
		digits = strings.TrimPrefix(digits, "86")
	}
	if len(digits) == 11 && digits[0] == '1' && strings.Trim(digits, "0123456789") == "" {
		return digits
	}
	return ""
}

func validEmail(text string) bool {
	address, err := mail.ParseAddress(text)
	return err == nil && address.Address == text
}

// 这里保持和网申复制面板一致的身份字段显示。
func maskRegistry(key, text string) string {
	switch key {
	case "profile.name", "profile.name_pinyin":
		return "•••"
	case "profile.phone":
		if digits := phoneDigits(text); digits != "" {
			return digits[:3] + " **** " + digits[7:]
		}
	case "profile.email":
		if validEmail(text) {
			if at := strings.LastIndexByte(text, '@'); at > 0 {
				return "****" + text[at:]
			}
		}
	}
	return strings.Repeat("•", utf8.RuneCountInString(text))
}

var errRegistryUnavailable = errors.New("登记库未初始化")

func (s *Service) RegistryFields(ctx context.Context) ([]RegistryEntry, error) {
	if s.registry == nil {
		return nil, errRegistryUnavailable
	}
	entries := make([]RegistryEntry, 0, len(RegistryFields))
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		values, err := s.registry.ValuesTx(ctx, tx)
		if err != nil {
			return errors.New("无法读取登记字段")
		}
		rows, err := sqlitegen.New(tx).ProfileRegistryTimes(ctx)
		if err != nil {
			return err
		}
		updatedAt := make(map[string]int64, len(rows))
		lastEducation := -1
		for _, row := range rows {
			updatedAt[row.Key] = row.UpdatedAt
			if _, index, ok := registryField(row.Key); ok && values[row.Key] != "" {
				lastEducation = max(lastEducation, index)
			}
		}
		add := func(field RegistryField) {
			value := values[field.Key]
			entry := RegistryEntry{RegistryField: field, Set: value != "", Display: value}
			if entry.Set {
				stamp := updatedAt[field.Key]
				entry.UpdatedAt = &stamp
				if field.Identity {
					entry.Display = maskRegistry(field.Key, value)
				}
			}
			entries = append(entries, entry)
		}
		for _, field := range RegistryFields {
			if !strings.HasPrefix(field.Key, "edu[]") {
				add(field)
			}
		}
		for i := 0; i <= lastEducation; i++ {
			for _, field := range RegistryFields {
				if strings.HasPrefix(field.Key, "edu[]") {
					field.Key = educationKey(field.Key, i)
					add(field)
				}
			}
		}
		return nil
	})
	return entries, err
}

func (s *Service) RevealRegistry(ctx context.Context, key string) (string, error) {
	if _, _, ok := registryField(key); !ok {
		return "", errors.New("登记字段未定义")
	}
	if s.registry == nil {
		return "", errRegistryUnavailable
	}
	values, err := s.registry.Values(ctx)
	if err != nil {
		return "", errors.New("无法读取登记字段")
	}
	return values[key], nil
}

func (s *Service) PutRegistry(ctx context.Context, key, value string) error {
	value, err := registryValue(key, value)
	if err != nil {
		return err
	}
	if s.registry == nil {
		return errRegistryUnavailable
	}
	if err := s.registry.Put(ctx, key, value, "manual"); err != nil {
		return errors.New("无法保存登记字段")
	}
	return nil
}

func (s *Service) DeleteRegistry(ctx context.Context, key string) error {
	if _, _, ok := registryField(key); !ok {
		return errors.New("登记字段未定义")
	}
	if s.registry == nil {
		return errRegistryUnavailable
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := s.registry.DeleteTx(ctx, tx, key)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, errors.New("无法删除登记字段")
		}
		return []store.Change{{Table: "registry_fields"}, {Table: "placeholder_map"}}, nil
	})
}

func (s *Service) RemoveEducation(ctx context.Context, index int) error {
	if index < 0 || index >= educationSlots {
		return errors.New("教育经历序号无效")
	}
	if s.registry == nil {
		return errRegistryUnavailable
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		for i := index; i < educationSlots; i++ {
			for _, field := range RegistryFields {
				if !strings.HasPrefix(field.Key, "edu[]") {
					continue
				}
				key := educationKey(field.Key, i)
				var err error
				if i == index {
					err = s.registry.DeleteTx(ctx, tx, key)
				} else {
					err = s.registry.RenameTx(ctx, tx, key, educationKey(field.Key, i-1))
				}
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return nil, errors.New("无法重排教育登记字段")
				}
			}
		}
		return []store.Change{{Table: "registry_fields"}, {Table: "placeholder_map"}}, nil
	})
}
