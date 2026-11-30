package main

import (
	"math"
	"testing"
)

// 外观设置从前端来，存之前要挡住乱值。
func TestThemeNormalize(t *testing.T) {
	ok, err := Theme{Points: []ThemePoint{{X: 1.4, Y: -0.2, Color: "#AABBCC"}}, Lightness: math.NaN(), Grain: 2}.normalize()
	if err != nil {
		t.Fatal(err)
	}
	if ok.Appearance != "system" || ok.Points[0].X != 1 || ok.Points[0].Y != 0 || ok.Lightness != 0 || ok.Grain != 1 {
		t.Fatalf("没夹到范围里：%+v", ok)
	}
	bad := []Theme{
		{Appearance: "sepia"},
		{Points: []ThemePoint{{Color: "red"}}},
		{Points: []ThemePoint{{Color: "#000000"}, {Color: "#000000"}, {Color: "#000000"}, {Color: "#000000"}}},
	}
	for _, theme := range bad {
		if _, err := theme.normalize(); err == nil {
			t.Fatalf("应当拒绝：%+v", theme)
		}
	}
}
