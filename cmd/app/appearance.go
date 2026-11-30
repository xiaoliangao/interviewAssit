package main

// 设置 · 外观：浅色 / 深色 / 跟随系统，加上窗口底色的主题。做法借鉴 Seedmux 的主题色盘：
// 最多 3 个色点（颜色 + 在底色里的位置）、底色明暗、颗粒多少。存在 settings 表的 ui.theme，跟着备份走。

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"

	"cv/internal/store"

	"github.com/egoist/mygo"
)

const themeKey = "ui.theme"

// ThemePoint 是色盘上的一个点。X、Y 从左上角量，0–1；同一个位置也是它在窗口底色里那团颜色的中心。
type ThemePoint struct {
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Color string  `json:"color"` // #rrggbb
}

type Theme struct {
	Appearance string       `json:"appearance"` // system | light | dark
	Points     []ThemePoint `json:"points"`     // 0–3 个，没有就是默认的中性灰
	Lightness  float64      `json:"lightness"`  // 0–1，底色明暗
	Grain      float64      `json:"grain"`      // 0–1，颗粒多少
}

func defaultTheme() Theme {
	return Theme{Appearance: "system", Points: []ThemePoint{}, Lightness: 0.62}
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// normalize 不信前端传来的值：外观只认三种，数夹到 0–1，色点最多 3 个、颜色必须是 #rrggbb。
func (t Theme) normalize() (Theme, error) {
	switch t.Appearance {
	case "system", "light", "dark":
	case "":
		t.Appearance = "system"
	default:
		return t, fmt.Errorf("外观只能是 system、light 或 dark，收到 %q", t.Appearance)
	}
	if len(t.Points) > 3 {
		return t, errors.New("色点最多 3 个")
	}
	clamp := func(v float64) float64 {
		if math.IsNaN(v) {
			return 0
		}
		return math.Min(1, math.Max(0, v))
	}
	points := make([]ThemePoint, 0, len(t.Points))
	for _, p := range t.Points {
		if !hexColor.MatchString(p.Color) {
			return t, fmt.Errorf("颜色要写成 #rrggbb，收到 %q", p.Color)
		}
		points = append(points, ThemePoint{X: clamp(p.X), Y: clamp(p.Y), Color: p.Color})
	}
	t.Points = points
	t.Lightness = clamp(t.Lightness)
	t.Grain = clamp(t.Grain)
	return t, nil
}

func loadTheme(ctx context.Context, db *store.DB) (Theme, error) {
	raw, err := db.GetSetting(ctx, themeKey)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultTheme(), nil
	}
	if err != nil {
		return Theme{}, err
	}
	t := defaultTheme()
	if err := json.Unmarshal(raw, &t); err != nil {
		return defaultTheme(), nil // 存坏了就用默认，不挡住启动
	}
	if t, err = t.normalize(); err != nil {
		return defaultTheme(), nil
	}
	return t, nil
}

// Appearance 绑定给前端：Get 读、Save 存并立刻切换窗口的浅色 / 深色。
type Appearance struct{ db *store.DB }

func (a Appearance) Get(ctx context.Context) (Theme, error) {
	return loadTheme(ctx, a.db)
}

func (a Appearance) Save(ctx context.Context, t Theme) (Theme, error) {
	t, err := t.normalize()
	if err != nil {
		return Theme{}, err
	}
	raw, err := json.Marshal(t)
	if err != nil {
		return Theme{}, err
	}
	if err := a.db.PutSetting(ctx, themeKey, raw); err != nil {
		return Theme{}, err
	}
	mygo.Theme.SetSource(mygo.ThemeSource(t.Appearance))
	return t, nil
}
