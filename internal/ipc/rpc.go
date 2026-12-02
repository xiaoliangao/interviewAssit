package ipc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	socketName = "app.sock"
	rpcVersion = "2.0"
)

// 连上、读请求和内置方法（status、jobs.list）最多 5 秒；App 注册的方法（助手的工具、agent.show）要等模型或
// 内置浏览器，执行最多 3 分钟（12-01 改：原来一律 5 秒，读牛客这类要开内置浏览器的网页会被中途断开）。
var (
	timeout       = 5 * time.Second
	methodTimeout = 3 * time.Minute
)

var ErrNotRunning = errors.New("App 没有运行")
var ErrInvalidParams = errors.New("本机通道参数无效")

type Handler func(context.Context, json.RawMessage) (any, error)

type Status struct {
	Running bool `json:"running"`
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type Server struct {
	cancel context.CancelFunc
	done   chan struct{}
}

func Start(ctx context.Context, dataDir string, jobsList func(context.Context) (any, error)) (*Server, error) {
	return StartWithMethods(ctx, dataDir, jobsList, nil)
}

// StartWithMethods 保留内置方法，并为 App 的其他模块注册额外方法。
func StartWithMethods(ctx context.Context, dataDir string, jobsList func(context.Context) (any, error), extra map[string]Handler) (*Server, error) {
	if dataDir == "" || jobsList == nil {
		return nil, errors.New("本机通道需要数据目录和岗位查询")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	path, err := channelPath(dataDir)
	if err != nil {
		return nil, err
	}
	handlers := make(map[string]Handler, len(extra))
	for name, handler := range extra {
		if name == "" || name == "jobs.list" || handler == nil {
			return nil, errors.New("本机通道方法名或处理函数无效")
		}
		handlers[name] = handler
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(dataDir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("本机通道需要普通应用数据目录")
	}
	release, err := prepareChannel(path, info)
	if err != nil {
		return nil, err
	}
	ready := false
	defer func() {
		if !ready {
			release()
		}
	}()
	if err := clearStaleSocket(ctx, path); err != nil {
		return nil, err
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	if err := protectSocket(path); err != nil {
		listener.Close()
		return nil, err
	}

	ctx, cancel := context.WithCancel(ctx)
	server := &Server{cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(server.done)
		defer release()
		stop := context.AfterFunc(ctx, func() { _ = listener.Close() })
		defer stop()
		defer listener.Close()
		var connections sync.WaitGroup
		defer connections.Wait()
		for {
			conn, err := listener.AcceptUnix()
			if err != nil {
				cancel()
				return
			}
			connections.Go(func() { serveRequest(ctx, conn, jobsList, handlers) })
		}
	}()
	ready = true
	return server, nil
}

func (s *Server) Close() {
	s.cancel()
	<-s.done
}

func clearStaleSocket(ctx context.Context, path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSocket == 0 {
		return errors.New("本机通道路径已被其他文件占用")
	}
	conn, err := (&net.Dialer{Timeout: timeout}).DialContext(ctx, "unix", path)
	if err == nil {
		conn.Close()
		return errors.New("App 的本机通道已启动")
	}
	if !missingSocket(err) {
		return err
	}
	current, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !os.SameFile(info, current) {
		return errors.New("本机通道路径已变化")
	}
	return os.Remove(path)
}

func serveRequest(parent context.Context, conn net.Conn, jobsList func(context.Context) (any, error), extra map[string]Handler) {
	defer conn.Close()
	readCtx, cancelRead := context.WithTimeout(parent, timeout)
	stopRead := context.AfterFunc(readCtx, func() { _ = conn.Close() })
	reader := bufio.NewScanner(conn)
	scanned := reader.Scan()
	closed := !stopRead()
	cancelRead()
	if !scanned || closed {
		return
	}
	response := rpcResponse{JSONRPC: rpcVersion, ID: json.RawMessage("null")}
	var request rpcRequest
	switch {
	case !json.Valid(reader.Bytes()):
		response.Error = &rpcError{-32700, "JSON 格式错误"}
	case json.Unmarshal(reader.Bytes(), &request) != nil || request.JSONRPC != rpcVersion || request.Method == "" || !validID(request.ID):
		response.Error = &rpcError{-32600, "请求格式错误"}
	default:
		if request.ID != nil {
			response.ID = request.ID
		}
		limit := timeout
		if request.Method != "status" && extra[request.Method] != nil {
			limit = methodTimeout
		}
		ctx, cancel := context.WithTimeout(parent, limit)
		defer cancel()
		stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
		defer stop()
		response.Result, response.Error = call(ctx, request, jobsList, extra)
		if request.ID == nil {
			return
		}
	}
	_ = json.NewEncoder(conn).Encode(response)
}

func validID(id json.RawMessage) bool {
	if len(id) == 0 || string(id) == "null" {
		return true
	}
	c := id[0]
	return c == '"' || c == '-' || c >= '0' && c <= '9'
}

func call(ctx context.Context, request rpcRequest, jobsList func(context.Context) (any, error), extra map[string]Handler) (json.RawMessage, *rpcError) {
	if len(request.Params) > 0 && (request.Method == "status" || extra[request.Method] == nil) {
		var array []json.RawMessage
		var object map[string]json.RawMessage
		if (json.Unmarshal(request.Params, &array) != nil || len(array) != 0) &&
			(json.Unmarshal(request.Params, &object) != nil || len(object) != 0) {
			return nil, &rpcError{-32602, "该方法不接受参数"}
		}
	}
	if handler := extra[request.Method]; handler != nil {
		result, err := handler(ctx, request.Params)
		if errors.Is(err, ErrInvalidParams) {
			return nil, &rpcError{-32602, err.Error()}
		}
		if err != nil {
			// 通道只有本机这个账户能连（0600），错误本来就是写给你看的中文说明：照原样给命令行，
			// 不再只回「无法完成此本机操作」（12-01 用命令行走查时发现看不出原因）
			message := err.Error()
			if message == "" || len(message) > 500 {
				message = "无法完成此本机操作"
			}
			return nil, &rpcError{-32603, message}
		}
		return encodeResult(result)
	}

	var result any
	switch request.Method {
	case "status":
		result = Status{Running: true}
	case "jobs.list":
		var err error
		result, err = jobsList(ctx)
		if err != nil {
			return nil, &rpcError{-32603, "无法读取岗位"}
		}
	default:
		return nil, &rpcError{-32601, "方法不存在"}
	}
	return encodeResult(result)
}

func encodeResult(result any) (json.RawMessage, *rpcError) {
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, &rpcError{-32603, "无法编码结果"}
	}
	return encoded, nil
}

func Call(ctx context.Context, dataDir, method string) (json.RawMessage, error) {
	return CallWithParams(ctx, dataDir, method, nil)
}

func CallWithParams(ctx context.Context, dataDir, method string, params json.RawMessage) (json.RawMessage, error) {
	path, err := channelPath(dataDir)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotRunning
	}
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSocket == 0 {
		return nil, errors.New("本机通道路径已被其他文件占用")
	}
	// 连接 5 秒内要建好；等结果按 App 那边最长的方法时限（多留 10 秒），超时由 App 那边先断
	dialCtx, cancelDial := context.WithTimeout(ctx, timeout)
	defer cancelDial()
	ctx, cancel := context.WithTimeout(ctx, methodTimeout+10*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(dialCtx, "unix", path)
	if missingSocket(err) {
		return nil, ErrNotRunning
	}
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	request := rpcRequest{JSONRPC: rpcVersion, ID: json.RawMessage("1"), Method: method, Params: params}
	if err := json.NewEncoder(conn).Encode(request); err != nil {
		return nil, err
	}
	var response rpcResponse
	if err := json.NewDecoder(conn).Decode(&response); err != nil {
		return nil, err
	}
	if response.JSONRPC != rpcVersion || string(response.ID) != "1" {
		return nil, errors.New("App 返回了无效的本机通道响应")
	}
	if response.Error != nil {
		return nil, fmt.Errorf("%s（%d）", response.Error.Message, response.Error.Code)
	}
	if response.Result == nil {
		return nil, errors.New("App 返回的本机通道响应缺少结果")
	}
	return response.Result, nil
}

func channelPath(dataDir string) (string, error) {
	dir, err := filepath.Abs(dataDir)
	if err != nil {
		return "", err
	}
	path := SocketPath(dir)
	return path, checkSocketPath(path)
}
