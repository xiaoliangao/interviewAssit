package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"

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
	_, err = fmt.Fprintln(out, string(result))
	return err
}
