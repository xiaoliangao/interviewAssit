package main

// 设置 · 花费、设置 · 数据与备份的绑定（11-30 补页面）。只读写已有的设置项、调用已有的服务：
//   - 花费：本月用量汇总见 spending.go（Spending.Month）；这里是每轮助手上限 agent.turn_budget_cny
//     （COST-05，默认 ¥2）和每份网申上限 applier.cost_cap（设计「网申 · 上限」）。月度上限走 ModelSettings.SetMonthlyBudget。
//   - 数据与备份：备份文件夹 backup_dir（MIG-04「备份到你指定的文件夹」）、立即备份、最近一次的时间和留存份数。
//     界面上不出现路径，只给文件夹名；密钥文件不在备份里（store.Backup 只备份数据库、快照、转写和附件）。

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/applier"
)

const (
	turnCapSetting = "agent.turn_budget_cny" // 元（小数）；读法见 internal/agent/turn.go 的 turnBudget
	// 两项的默认值和 internal/agent（defaultTurnBudget）、internal/applier（defaultCostCap）一致
	defaultTurnCapCNY    = 2.0
	defaultApplyCapMicro = 500_000
	maxCapCNY            = 100_000
)

type SpendingBinding struct{ c *core }

type SpendCaps struct {
	TurnCNY  float64 `json:"turn_cny"`
	ApplyCNY float64 `json:"apply_cny"`
}

// Caps 读每轮助手上限和每份网申上限，没设过的给默认值。
func (b SpendingBinding) Caps(ctx context.Context) (SpendCaps, error) {
	caps := SpendCaps{TurnCNY: defaultTurnCapCNY, ApplyCNY: defaultApplyCapMicro / 1e6}
	if raw, err := b.c.DB.GetSetting(ctx, turnCapSetting); err == nil {
		if json.Unmarshal(raw, &caps.TurnCNY) != nil {
			return caps, errors.New("助手每轮上限的设置无效")
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return caps, err
	}
	if raw, err := b.c.DB.GetSetting(ctx, applier.CostCapSetting); err == nil {
		var micro int64
		if json.Unmarshal(raw, &micro) != nil {
			return caps, errors.New("网申上限的设置无效")
		}
		caps.ApplyCNY = float64(micro) / 1e6
	} else if !errors.Is(err, sql.ErrNoRows) {
		return caps, err
	}
	return caps, nil
}

func validCap(cny float64) error {
	if math.IsNaN(cny) || math.IsInf(cny, 0) || cny <= 0 || cny > maxCapCNY {
		return errors.New("上限须为大于 0 的人民币金额")
	}
	return nil
}

// SetTurnCap 改助手每轮的花费上限（元）。
func (b SpendingBinding) SetTurnCap(ctx context.Context, cny float64) error {
	if err := validCap(cny); err != nil {
		return err
	}
	raw, _ := json.Marshal(math.Round(cny*100) / 100)
	return b.c.DB.PutSetting(ctx, turnCapSetting, raw)
}

// SetApplyCap 改每份网申的模型花费上限（元；存成微元整数）。
func (b SpendingBinding) SetApplyCap(ctx context.Context, cny float64) error {
	if err := validCap(cny); err != nil {
		return err
	}
	raw, _ := json.Marshal(int64(math.Round(cny*100) * 10_000))
	return b.c.DB.PutSetting(ctx, applier.CostCapSetting, raw)
}

type DataBinding struct{ c *core }

// BackupInfo：folder 是自选文件夹的名字（默认位置时为空串）；last_at 是最近一份的时间（毫秒，没有为 0）。
type BackupInfo struct {
	Folder string `json:"folder"`
	Count  int    `json:"count"`
	LastAt int64  `json:"last_at"`
}

// backupDir 和 store.Backup 取文件夹的规则一致：backup_dir 是非空绝对路径就用它，否则用数据目录里的默认位置。
func (b DataBinding) backupDir(ctx context.Context) (string, bool, error) {
	raw, err := b.c.DB.GetSetting(ctx, "backup_dir")
	if errors.Is(err, sql.ErrNoRows) {
		return b.c.DB.Layout.Backups, false, nil
	}
	if err != nil {
		return "", false, err
	}
	var dir string
	if json.Unmarshal(raw, &dir) != nil {
		return "", false, errors.New("备份文件夹的设置无效")
	}
	if dir == "" {
		return b.c.DB.Layout.Backups, false, nil
	}
	return dir, true, nil
}

// Backups 读备份文件夹里 cv-daily-* 的份数和最近一份的时间（名字里是 UTC 时间，见 store.Backup）。
func (b DataBinding) Backups(ctx context.Context) (BackupInfo, error) {
	dir, custom, err := b.backupDir(ctx)
	if err != nil {
		return BackupInfo{}, err
	}
	info := BackupInfo{}
	if custom {
		info.Folder = filepath.Base(dir)
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return info, nil
	}
	if err != nil {
		return info, errors.New("读不到备份文件夹")
	}
	for _, e := range entries {
		name, ok := strings.CutPrefix(e.Name(), "cv-daily-")
		if !ok || !e.IsDir() {
			continue
		}
		at, err := time.Parse("20060102T150405.000000000Z", name)
		if err != nil {
			continue
		}
		info.Count++
		info.LastAt = max(info.LastAt, at.UnixMilli())
	}
	return info, nil
}

// ChooseBackupFolder 弹出选文件夹；取消时什么都不改。不能选 App 的数据目录或它里面的文件夹。
func (b DataBinding) ChooseBackupFolder(ctx context.Context) (BackupInfo, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Title: "选择备份文件夹", ButtonLabel: "选择", Directory: true, CreateDirectories: true})
	if err != nil || len(paths) == 0 {
		info, readErr := b.Backups(ctx)
		return info, errors.Join(err, readErr)
	}
	dir := filepath.Clean(paths[0])
	if !filepath.IsAbs(dir) {
		return BackupInfo{}, errors.New("备份文件夹无效")
	}
	root, _ := filepath.EvalSymlinks(b.c.DB.Layout.Root)
	chosen, _ := filepath.EvalSymlinks(dir)
	if rel, err := filepath.Rel(root, chosen); root != "" && chosen != "" && err == nil &&
		rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return BackupInfo{}, errors.New("备份文件夹不能放在 App 的数据目录里")
	}
	raw, _ := json.Marshal(dir)
	if err := b.c.DB.PutSetting(ctx, "backup_dir", raw); err != nil {
		return BackupInfo{}, err
	}
	return b.Backups(ctx)
}

// UseDefaultBackupFolder 改回默认位置（数据目录里的 backups）。
func (b DataBinding) UseDefaultBackupFolder(ctx context.Context) error {
	return b.c.DB.PutSetting(ctx, "backup_dir", json.RawMessage(`""`))
}

// BackupNow 立即做一份备份，规则和每天的那份一样（留最近 14 份）。
func (b DataBinding) BackupNow(ctx context.Context) (BackupInfo, error) {
	if _, err := b.c.DB.Backup(ctx, time.Now()); err != nil {
		return BackupInfo{}, err
	}
	return b.Backups(ctx)
}

// OpenBackupFolder 在访达（Windows 上是资源管理器）里打开备份文件夹。
func (b DataBinding) OpenBackupFolder(ctx context.Context) error {
	dir, _, err := b.backupDir(ctx)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return errors.New("无法创建备份文件夹")
	}
	return mygo.Shell.OpenPath(dir)
}
