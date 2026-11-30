package resume

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"strings"
	"text/template"
)

//go:embed templates/*.typ
var templates embed.FS

var sourceTemplate = template.Must(template.New("resume").Parse(`#let data = json(bytes({{.Data}}))
#let density = {{.Density}}
#let preview = {{.Preview}}
{{.Common}}
{{.Layout}}`))

var typstEscape = strings.NewReplacer("\\", "\\\\", "\"", "\\\"")

func sourceFor(data renderData, layout layout, density int, preview bool) ([]byte, error) {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(data); err != nil {
		return nil, err
	}
	common, err := templates.ReadFile("templates/common.typ")
	if err != nil {
		return nil, err
	}
	body, err := templates.ReadFile("templates/" + layout.key + ".typ")
	if err != nil {
		return nil, err
	}

	// 内嵌 JSON 使冻结的源文件不依赖临时目录中的其他文件。
	literal := "\"" + typstEscape.Replace(strings.TrimSuffix(encoded.String(), "\n")) + "\""
	var source bytes.Buffer
	if err := sourceTemplate.Execute(&source, struct {
		Data    string
		Density int
		Preview bool
		Common  string
		Layout  string
	}{literal, density, preview, string(common), string(body)}); err != nil {
		return nil, fmt.Errorf("生成 Typst 源文件：%w", err)
	}
	return source.Bytes(), nil
}
