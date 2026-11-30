package pagescripts

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed *.js *.schema.json page/*.js page/*.schema.json page/common.inc
var scripts embed.FS

type PageScript struct {
	Body   string
	schema *jsonschema.Schema
}

var registeredScripts = loadScripts()

func Script(name string) PageScript {
	script, ok := registeredScripts[name]
	if !ok {
		panic("未知的页面脚本 " + name)
	}
	return script
}

func (s PageScript) Decode(raw json.RawMessage, result any) error {
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil || s.schema.Validate(value) != nil || json.Unmarshal(raw, result) != nil {
		return errors.New("脚本结果与预期格式不符")
	}
	return nil
}

func loadScripts() map[string]PageScript {
	common, err := scripts.ReadFile("page/common.inc")
	if err != nil {
		panic(err)
	}
	result := make(map[string]PageScript)
	err = fs.WalkDir(scripts, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || path.Ext(name) != ".js" {
			return err
		}
		body, err := scripts.ReadFile(name)
		if err != nil {
			return err
		}
		key := strings.TrimSuffix(name, ".js")
		schemaPath := key + ".schema.json"
		schemaJSON, err := scripts.ReadFile(schemaPath)
		if err != nil {
			return err
		}
		resource, err := jsonschema.UnmarshalJSON(bytes.NewReader(schemaJSON))
		if err != nil {
			return fmt.Errorf("%s: %w", schemaPath, err)
		}
		compiler := jsonschema.NewCompiler()
		if err := compiler.AddResource(schemaPath, resource); err != nil {
			return err
		}
		schema, err := compiler.Compile(schemaPath)
		if err != nil {
			return err
		}
		if strings.HasPrefix(name, "page/") {
			body = []byte(string(common) + "\n" + string(body))
		}
		result[key] = PageScript{Body: string(body), schema: schema}
		return nil
	})
	if err != nil {
		panic(err)
	}
	return result
}
