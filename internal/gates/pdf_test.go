package gates

import "testing"

func TestCheckPDF(t *testing.T) {
	cases, err := pdfCases()
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		if c.Error != "" {
			t.Errorf("%s：%s", c.Name, c.Error)
		}
	}
}
