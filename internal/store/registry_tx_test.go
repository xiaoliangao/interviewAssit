package store

import (
	"database/sql"
	"maps"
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

func TestEducationTxOnlyReadsGreetingFields(t *testing.T) {
	db := openTest(t)
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	r := db.Registry(sealer)
	values := map[string]string{"edu[0].degree": "本科", "edu[0].major": "软件工程", "edu[0].end": "2028.06"}
	for k, v := range values {
		if err := r.Put(t.Context(), k, v, "test"); err != nil {
			t.Fatal(err)
		}
	}
	// 无关密文即使损坏也不能影响读取。
	sqlTestExec(t.Context(), t, db, `INSERT INTO registry_fields(key,value,encrypted,updated_at) VALUES('edu[0].school',x'00',1,1),('profile.name',x'00',1,1)`)
	if err := db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		got, err := r.EducationTx(t.Context(), tx)
		if !maps.Equal(got, values) {
			t.Errorf("教育字段 %v", got)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
