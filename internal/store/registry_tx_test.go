package store

import (
	"database/sql"
	"testing"

	"cv/internal/llm/redact"
	"cv/internal/secrets"
)

// 删登记字段后，旧对话里指向它的占位符照样能还原；改名时占位符跟着走。
func TestRegistryDeleteAndRenameKeepPlaceholders(t *testing.T) {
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
	reg := db.Registry(sealer)
	scope := redact.Scope{Kind: redact.ScopeConversation, ID: 1}
	sqlTestExec(ctx, t, db, "INSERT INTO conversations (id,title,status,created_at,updated_at) VALUES (1,'测试对话','done',1,1)")
	err = db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		for k, v := range map[string]string{"profile.phone": "199 0000 0001", "edu[1].school": "示例大学"} {
			if err := reg.PutTx(ctx, tx, k, v, "test"); err != nil {
				return nil, err
			}
		}
		return []Change{{Table: "registry_fields"}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range []redact.Entry{
		{Token: "⟦PHONE_1⟧", Category: "PHONE", RegistryKey: "profile.phone"},
		{Token: "⟦SCHOOL_1⟧", Category: "SCHOOL", RegistryKey: "edu[1].school"},
	} {
		if err := db.Save(ctx, scope, e); err != nil {
			t.Fatal(err)
		}
	}
	err = db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		if err := reg.DeleteTx(ctx, tx, "profile.phone"); err != nil {
			return nil, err
		}
		return nil, reg.RenameTx(ctx, tx, "edu[1].school", "edu[0].school")
	})
	if err != nil {
		t.Fatal(err)
	}
	values, err := reg.Values(ctx)
	if err != nil || values["profile.phone"] != "" || values["edu[0].school"] != "示例大学" || len(values) != 1 {
		t.Fatalf("登记库：%v %v", values, err)
	}
	entries, err := db.Load(ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		switch e.Token {
		case "⟦PHONE_1⟧":
			plain, err := sealer.Open(e.Sealed)
			if e.RegistryKey != "" || err != nil || string(plain) != "199 0000 0001" {
				t.Fatalf("删掉后占位符还原不了：%+v %v", e, err)
			}
		case "⟦SCHOOL_1⟧":
			if e.RegistryKey != "edu[0].school" {
				t.Fatalf("改名后占位符没跟着走：%+v", e)
			}
		}
	}
}
