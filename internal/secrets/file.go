package secrets

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

type File struct {
	path string
}

// 同一个 App 内的配置、语音和模型设置可能同时保存。
var fileMu sync.Mutex

func Open(dataDir string) (*File, error) {
	if dataDir == "" {
		return nil, errors.New("缺少密钥文件目录")
	}
	dataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}
	file := &File{path: filepath.Join(dataDir, "secrets.json")}
	fileMu.Lock()
	defer fileMu.Unlock()
	fields, err := file.read()
	if errors.Is(err, fs.ErrNotExist) {
		fields = make(map[string]json.RawMessage)
	} else if err != nil {
		return nil, err
	}
	if _, ok := fields["master_key"]; ok {
		if _, err := parseMasterKey(fields); err != nil {
			return nil, err
		}
		return file, nil
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	defer clear(key)
	fields["master_key"] = json.RawMessage(`"` + base64.StdEncoding.EncodeToString(key) + `"`)
	if err := file.write(fields); err != nil {
		return nil, err
	}
	return file, nil
}

func (f *File) Read() (map[string]json.RawMessage, error) {
	fileMu.Lock()
	defer fileMu.Unlock()
	return f.read()
}

// Update 在一个读改写内保留调用方无需修改的 JSON 字段。
func (f *File) Update(edit func(map[string]json.RawMessage) error) error {
	fileMu.Lock()
	defer fileMu.Unlock()
	fields, err := f.read()
	if err != nil {
		return err
	}
	key := bytes.Clone(fields["master_key"])
	if err := edit(fields); err != nil {
		return err
	}
	if !bytes.Equal(fields["master_key"], key) {
		return errors.New("不能在编辑设置时更换主密钥")
	}
	return f.write(fields)
}

func (f *File) MasterKey() ([]byte, error) {
	fields, err := f.Read()
	if err != nil {
		return nil, err
	}
	return parseMasterKey(fields)
}

func parseMasterKey(fields map[string]json.RawMessage) ([]byte, error) {
	var encoded string
	if err := json.Unmarshal(fields["master_key"], &encoded); err != nil {
		return nil, errors.New("secrets.json 的主密钥无效")
	}
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(key) != 32 {
		return nil, errors.New("secrets.json 的主密钥无效")
	}
	return key, nil
}

func (f *File) read() (map[string]json.RawMessage, error) {
	info, err := os.Lstat(f.path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("secrets.json 必须是普通文件")
	}
	if info.Mode().Perm() != 0600 {
		if err := os.Chmod(f.path, 0600); err != nil {
			return nil, err
		}
	}
	data, err := os.ReadFile(f.path)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil || fields == nil {
		return nil, errors.New("无法解析 secrets.json")
	}
	return fields, nil
}

func (f *File) write(fields map[string]json.RawMessage) error {
	var keys []string
	for key, value := range fields {
		if !json.Valid(value) {
			return errors.New("密钥设置包含无效 JSON")
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var data bytes.Buffer
	data.WriteString("{\n")
	for i, key := range keys {
		if i > 0 {
			data.WriteString(",\n")
		}
		encodedKey, err := json.Marshal(key)
		if err != nil {
			return err
		}
		data.WriteString("  ")
		data.Write(encodedKey)
		data.WriteString(": ")
		data.Write(fields[key])
	}
	data.WriteString("\n}\n")

	tmp, err := os.CreateTemp(filepath.Dir(f.path), ".secrets-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0600); err != nil {
		return errors.Join(err, tmp.Close())
	}
	if _, err := tmp.Write(data.Bytes()); err != nil {
		return errors.Join(err, tmp.Close())
	}
	if err := errors.Join(tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), f.path)
}
