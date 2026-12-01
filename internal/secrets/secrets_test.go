package secrets

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSealer(t *testing.T) {
	s, err := NewSealer(bytes.Repeat([]byte{1}, 32))
	if err != nil {
		t.Fatal(err)
	}
	unrelated, err := NewSealer(bytes.Repeat([]byte{2}, 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name  string
		plain []byte
	}{
		{"空值", nil},
		{"UTF-8", []byte("金丝雀甲")},
		{"二进制", []byte{0, 255, 10}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			first, err := s.Seal(tt.plain)
			if err != nil {
				t.Fatal(err)
			}
			second, err := s.Seal(tt.plain)
			if err != nil || bytes.Equal(first, second) {
				t.Fatal("相同输入必须使用不同的随机 nonce", err)
			}
			out, err := s.Open(first)
			if err != nil || !bytes.Equal(out, tt.plain) {
				t.Fatal("往返结果不一致", err)
			}
			if _, err := unrelated.Open(first); err == nil {
				t.Fatal("错误密钥解密成功")
			}
			first[len(first)-1] ^= 1
			if _, err := s.Open(first); err == nil {
				t.Fatal("被篡改的密文解密成功")
			}
		})
	}
}

func TestMigrationOfSecretsFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secrets.json")
	initial := `{"bailian":{"workspace_id": "demo"}, "chat":{"model": "demo"}, "future":[1,  2]}`
	if err := os.WriteFile(path, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	key, err := f.MasterKey()
	if err != nil || len(key) != 32 {
		t.Fatalf("主密钥长度 = %d, %v", len(key), err)
	}
	if err := f.Update(func(fields map[string]json.RawMessage) error {
		fields["providers"] = json.RawMessage(`{"demo":{"kind":"openai"}}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	fields, err := reopened.Read()
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"bailian": `{"workspace_id": "demo"}`, "chat": `{"model": "demo"}`, "future": `[1,  2]`} {
		if string(fields[name]) != want {
			t.Fatalf("旧字段 %s 发生变化", name)
		}
	}
	secondKey, err := reopened.MasterKey()
	if err != nil || !bytes.Equal(key, secondKey) {
		t.Fatal("重新打开后主密钥发生变化", err)
	}
	info, err := os.Stat(path)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatalf("密钥文件权限错误：%v, %v", info, err)
	}
}
