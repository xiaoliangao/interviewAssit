package store

import (
	"bytes"
	"encoding/base64"
	"os"
	"testing"

	"cv/internal/llm/redact"
	"cv/internal/secrets"
)

func TestRegistryAndPlaceholdersKeepSecretsOutOfSQLite(t *testing.T) {
	ctx := t.Context()
	db := openTest(t)
	file, err := secrets.Open(db.Layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	key, err := file.MasterKey()
	if err != nil {
		t.Fatal(err)
	}
	sealer, err := secrets.NewSealer(key)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"id_number":         "金丝雀甲证件占位样本",
		"emergency_contact": "金丝雀乙 199 0000 0001",
	}
	registry := db.Registry(sealer)
	for name, value := range want {
		if err := registry.Put(ctx, name, value, "manual"); err != nil {
			t.Fatal(err)
		}
	}
	scope := redact.Scope{Kind: redact.ScopeTask, ID: 1}
	thirdParty := "canary@example.invalid"
	ciphertext, err := sealer.Seal([]byte(thirdParty))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range []redact.Entry{
		{Category: "PHONE", Token: "⟦PHONE_1⟧", RegistryKey: "emergency_contact"},
		{Category: "EMAIL", Token: "⟦EMAIL_1⟧", Sealed: ciphertext},
		{Category: "ORG", Token: "⟦ORG_1⟧", Plain: "示例公司"},
	} {
		if err := db.Save(ctx, scope, entry); err != nil {
			t.Fatal(err)
		}
		if err := db.Save(ctx, scope, entry); err == nil {
			t.Fatal("同一范围内重复占位符被覆盖")
		}
	}
	reopened, err := Open(ctx, db.Layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	values, err := reopened.Registry(sealer).Values(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range want {
		if values[name] != value {
			t.Fatalf("字段 %s 解密后不一致", name)
		}
	}
	entries, err := reopened.Load(ctx, scope)
	if err != nil || len(entries) != 3 || entries[0].RegistryKey != "emergency_contact" || !bytes.Equal(entries[1].Sealed, ciphertext) {
		t.Fatalf("重新打开后占位符对照不一致，条目数 = %d，错误 = %v", len(entries), err)
	}
	for _, path := range []string{db.Layout.Database, db.Layout.Database + "-wal", db.Layout.Database + "-shm"} {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, forbidden := range []string{want["id_number"], want["emergency_contact"], thirdParty, string(key), base64.StdEncoding.EncodeToString(key)} {
			if bytes.Contains(data, []byte(forbidden)) {
				t.Fatalf("%s 含有明文或主密钥", path)
			}
		}
	}
}
