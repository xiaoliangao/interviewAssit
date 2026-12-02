package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"

	"cv/internal/ipc"
)

func main() {
	if err := runCommand(context.Background(), os.Args[1:], os.Getenv("CV_DATA_DIR"), os.Stdout, ipc.CallFromCLI); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, dataDir string, out io.Writer) error {
	return runCommand(ctx, args, dataDir, out, ipc.CallWithParams)
}

func runCommand(ctx context.Context, args []string, dataDir string, out io.Writer,
	call func(context.Context, string, string, json.RawMessage) (json.RawMessage, error),
) error {
	var method string
	var params json.RawMessage
	switch {
	case slices.Equal(args, []string{"status"}) || slices.Equal(args, []string{"status", "--json"}):
		method = "status"
	case slices.Equal(args, []string{"jobs", "list", "--json"}):
		method = "jobs.list"
	case slices.Equal(args, []string{"export"}) || len(args) == 3 && args[0] == "export" && args[1] == "--out" && args[2] != "":
		method = "export"
	case slices.Equal(args, []string{"backup"}):
		method = "backup"
	case slices.Equal(args, []string{"gates", "test"}):
		method = "gates.test"
	case len(args) == 2 && args[0] == "rank" && args[1] != "score", len(args) == 3 && args[0] == "logs" && args[1] == "--task":
		id, err := strconv.ParseInt(args[len(args)-1], 10, 64)
		if err != nil || id <= 0 {
			return errors.New("编号须为正整数")
		}
		method = "rank"
		if args[0] == "logs" {
			method = "logs.task"
		}
		params, _ = json.Marshal(map[string]int64{"id": id})
	case len(args) == 3 && args[0] == "jobs" && args[1] == "import-csv":
		path, err := filepath.Abs(args[2])
		if err != nil {
			return err
		}
		method = "jobs.import-csv"
		params, _ = json.Marshal(map[string]string{"path": path})
	default:
		var err error
		method, params, err = agentCommand(args)
		if err != nil {
			return err
		}
	}
	if dataDir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		// 这里与 mygo.config.ts 的应用名一致，命令行不启动 MyGo。
		dataDir = filepath.Join(base, "CV")
	}
	result, err := call(ctx, dataDir, method, params)
	if err != nil {
		return err
	}
	if method == "export" {
		var markdown string
		if err := json.Unmarshal(result, &markdown); err != nil {
			return err
		}
		if len(args) == 3 {
			return writeExport(args[2], markdown)
		}
		_, err = io.WriteString(out, markdown)
		return err
	}
	if method == "gates.test" {
		var rows []struct{ Name, Error string }
		if err := json.Unmarshal(result, &rows); err != nil {
			return err
		}
		failed := 0
		for _, r := range rows {
			state := "通过"
			if r.Error != "" {
				failed++
				state = "失败 " + r.Error
			}
			if _, err := fmt.Fprintln(out, r.Name, state); err != nil {
				return err
			}
		}
		if failed != 0 {
			return fmt.Errorf("%d/%d 项失败", failed, len(rows))
		}
		_, err = fmt.Fprintf(out, "%d 项通过\n", len(rows))
		return err
	}
	_, err = fmt.Fprintln(out, string(result))
	return err
}

func writeExport(path, markdown string) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".cv-export-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(markdown)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
