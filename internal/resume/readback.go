package resume

type PDFReadback struct {
	Pages         []PDFPage `json:"pages"`
	Fonts         []PDFFont `json:"fonts"`
	FontsEmbedded bool      `json:"fontsEmbedded"`
	MissingGlyphs []string  `json:"missingGlyphs"`
}

type PDFFont struct {
	Name     string `json:"name"`
	Embedded bool   `json:"embedded"`
}

type PDFPage struct {
	Text      string       `json:"text"`
	Width     float64      `json:"width"`
	Height    float64      `json:"height"`
	Baselines []float64    `json:"baselines"`
	TextRuns  []PDFTextRun `json:"textRuns"`
	Links     []PDFLink    `json:"links"`
}

type PDFTextRun struct {
	Text   string  `json:"text"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type PDFLink struct {
	URI  string     `json:"uri"`
	Rect [4]float64 `json:"rect"`
}
