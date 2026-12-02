package llmcall

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"cv/internal/applog"
	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/llm/sentlog"
	"cv/internal/secrets"
	"cv/internal/store"
)

type Withdrawer interface {
	Withdraw(ctx context.Context, dedupeKey string) error
}

type Queue interface {
	Resume(ctx context.Context, id int64) error
}

type ProviderFactory func(name string, config llm.ProviderConfig) (llm.Provider, error)

type Deps struct {
	DB         *store.DB
	Secrets    *secrets.File
	Sealer     redact.Sealer
	Registry   redact.Registry
	Proposals  proposals.Creator
	Withdrawer Withdrawer
	Queue      Queue
	Log        *applog.Logger
	Now        func() time.Time
	Providers  ProviderFactory
	RetryBase  time.Duration
}

type Service struct {
	sentLog       *sentlog.Log
	httpProviders bool
	deps          Deps
	mu            sync.Mutex
	providerEpoch map[string]uint64
	catalogs      map[string]cachedCatalog

	wake        chan struct{}
	cancel      context.CancelFunc
	unsubscribe func()
	done        chan struct{}
}

var _ Caller = (*Service)(nil)

func New(deps Deps) (*Service, error) {
	if deps.DB == nil || deps.Secrets == nil || deps.Sealer == nil ||
		deps.Proposals == nil || deps.Withdrawer == nil || deps.Queue == nil {
		return nil, errors.New("模型调用需要数据库、密钥、加密器、卡片和队列")
	}
	if deps.Registry == nil {
		deps.Registry = deps.DB.Registry(deps.Sealer)
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Log == nil {
		var err error
		deps.Log, err = applog.New(deps.DB.Layout.Logs, redact.MaskForLog, deps.Now)
		if err != nil {
			return nil, err
		}
	}
	history, err := sentlog.Open(deps.DB.Layout.Root, deps.Now)
	if err != nil {
		return nil, err
	}
	httpProviders := deps.Providers == nil
	if httpProviders {
		deps.Providers = func(name string, config llm.ProviderConfig) (llm.Provider, error) {
			return llm.NewProvider(name, config, nil)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{
		sentLog: history, httpProviders: httpProviders,
		deps: deps, providerEpoch: make(map[string]uint64), catalogs: make(map[string]cachedCatalog),
		wake: make(chan struct{}, 1), cancel: cancel, done: make(chan struct{}),
	}
	s.unsubscribe = deps.DB.Subscribe(func(change store.Change) {
		if change.Table == "tasks" {
			s.wakeRecovery()
		}
	})
	if err := s.migrateRouting(ctx); err != nil {
		cancel()
		s.unsubscribe()
		return nil, err
	}
	if err := deps.DB.RemoveObsoleteBilling(ctx, deps.Now()); err != nil {
		cancel()
		s.unsubscribe()
		return nil, err
	}
	go s.runRecovery(ctx)
	s.wakeRecovery()
	return s, nil
}

// migrateRouting（12-01）：旧版只配了三档的，把强档（没有就标准、快）设成主模型，去掉三档和各任务的档位。
func (s *Service) migrateRouting(ctx context.Context) error {
	routing, err := s.readRouting(ctx)
	if err != nil || routing.Main != (llm.ModelRef{}) || len(routing.Tiers) == 0 {
		return err
	}
	routing.Main = routing.LegacyMain()
	routing.Tiers = nil
	for task, route := range routing.Tasks {
		route.Tier = ""
		if route == (llm.TaskRoute{}) {
			delete(routing.Tasks, task)
		} else {
			routing.Tasks[task] = route
		}
	}
	return s.putSetting(ctx, routingKey, routing)
}

func (s *Service) Close() {
	s.unsubscribe()
	s.cancel()
	<-s.done
}

func (s *Service) SentLog() *sentlog.Log { return s.sentLog }

func (s *Service) Settings() *Settings { return &Settings{service: s} }

func (s *Service) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	options, err := s.redactOptions(ctx)
	if err != nil {
		return nil, err
	}
	// 对照表按范围复用。重新打开才能读到最新的登记值和并行调用写入的编号。
	return redact.Open(ctx, scope, s.deps.DB, s.deps.Registry, s.deps.Sealer, options)
}

func (s *Service) Call(ctx context.Context, req Request) (Result, error) {
	return s.call(ctx, req, llm.ModelRef{})
}

const connectionTask llm.Task = "models.connection_test"

type generateFunc func(context.Context, llm.ProviderRequest, func(string) error) (llm.ProviderResponse, error)

func (fn generateFunc) Generate(ctx context.Context, in llm.ProviderRequest, emit func(string) error) (llm.ProviderResponse, error) {
	return fn(ctx, in, emit)
}

func (s *Service) call(ctx context.Context, req Request, probe llm.ModelRef) (Result, error) {
	call := req.Call
	if strings.TrimSpace(call.TraceID) == "" {
		call.TraceID = "llm-" + rand.Text()
	}
	options, err := s.redactOptions(ctx)
	if err != nil {
		return Result{}, err
	}
	logMask, err := redact.NewLogMasker(ctx, s.deps.Registry, options)
	if err != nil {
		return Result{}, err
	}
	trace := func(msg string) error {
		return s.deps.Log.Log(context.WithoutCancel(ctx), logMask(call.TraceID), slog.LevelInfo, logMask(msg))
	}

	config, err := s.snapshot(ctx)
	if err != nil {
		return Result{}, err
	}
	probing := probe != (llm.ModelRef{})
	if probing {
		config.routing = llm.Routing{Tasks: map[llm.Task]llm.TaskRoute{connectionTask: {Model: probe}}}
	}
	primary, fallback, err := config.routing.Resolve(call.Task)
	if err != nil {
		return Result{}, err
	}

	if err := trace("脱敏"); err != nil {
		return Result{}, err
	}
	session, err := redact.Open(ctx, req.Scope, s.deps.DB, s.deps.Registry, s.deps.Sealer, options)
	if err != nil {
		return Result{}, err
	}
	if err := maskRequest(ctx, session, &call); err != nil {
		return Result{}, err
	}
	call.Restorer = session

	var sentLogged bool
	var attempt *sentlog.Attempt
	var probeErr error
	var providerErr *llm.ProviderError
	gateway := llm.Gateway{
		Routing:   config.routing,
		Providers: make(map[string]llm.Provider), RetryBase: s.deps.RetryBase,
		Record: func(ctx context.Context, record llm.UsageRecord) error {
			// 网关把适配器提前拒绝也视为一次尝试，用量只记录真正发出的请求。
			if attempt == nil {
				return nil
			}
			var input, output *int64
			if record.Reported {
				input, output = &record.InputTokens, &record.OutputTokens
			}
			err := errors.Join(s.recordUsage(ctx, record), attempt.Finish(input, output))
			attempt = nil
			return err
		},
	}
	for _, model := range []llm.ModelRef{primary, fallback} {
		name := model.Provider
		if name == "" || gateway.Providers[name] != nil {
			continue
		}
		var backend llm.Provider
		providerConfig, configured := config.providers[name]
		gateway.Providers[name] = generateFunc(func(ctx context.Context, in llm.ProviderRequest, emit func(string) error) (llm.ProviderResponse, error) {
			providerErr = nil
			if !probing {
				if err := s.checkProvider(ctx, name, call.TaskID); err != nil {
					return llm.ProviderResponse{}, err
				}
			}
			if !configured {
				return llm.ProviderResponse{}, fmt.Errorf("模型服务商 %q 尚未配置", name)
			}
			if backend == nil {
				var createErr error
				backend, createErr = s.deps.Providers(name, providerConfig)
				if createErr != nil {
					errors.As(createErr, &providerErr)
					return llm.ProviderResponse{}, createErr
				}
				if backend == nil {
					return llm.ProviderResponse{}, errors.New("未能建立模型服务商连接")
				}
			}
			if !sentLogged {
				if err := trace("发送"); err != nil {
					return llm.ProviderResponse{}, err
				}
				sentLogged = true
			}
			if err := ctx.Err(); err != nil {
				return llm.ProviderResponse{}, err
			}
			parts, err := llm.SentParts(providerConfig.Kind, in)
			if err != nil {
				return llm.ProviderResponse{}, err
			}
			attempt = s.sentLog.Track(sentlog.SentRecord{Task: string(call.Task), Provider: in.Model.Provider, Model: in.Model.Model, Parts: parts})
			if s.httpProviders {
				ctx = attempt.Trace(ctx)
			} else {
				// 注入的进程内服务商在 Generate 收到入参时就已交付。
				attempt.Start()
			}
			response, err := backend.Generate(ctx, in, emit)
			errors.As(err, &providerErr)
			if probing && err != nil {
				var incomplete *llm.IncompleteOutputError
				if errors.As(err, &incomplete) {
					return response, nil // 一个 token 达到输出上限也能证明连接可用。
				}
				probeErr = err
				return response, errors.New("连接测试失败") // 网关只发送这一次。
			}
			return response, err
		})
	}

	answer, callErr := gateway.Call(ctx, call)
	result := Result{
		Masked: answer.Message, Model: answer.Model, ModelChange: answer.ModelChange,
		PromptVersion: answer.PromptVersion, StopReason: answer.StopReason, Usage: answer.Usage,
	}
	if providerErr != nil && isBlocking(providerErr.Kind) {
		blockErr := s.blockProvider(context.WithoutCancel(ctx), answer.Model, config.providers[answer.Model.Provider], config.epochs[answer.Model.Provider], call.TaskID, providerErr)
		callErr = errors.Join(blockErr, callErr)
	}
	if probeErr != nil {
		callErr = errors.Join(probeErr, callErr)
	}
	if answer.Attempt == 0 || !sentLogged {
		return result, callErr
	}

	var invalid *llm.StructuredOutputError
	if errors.As(callErr, &invalid) {
		callErr = errors.Join(callErr, trace("校验结构失败："+invalid.Error()))
	} else if callErr == nil {
		callErr = trace("校验结构")
	}
	if callErr != nil && (len(call.OutputSchema) != 0 || answer.Text() == "") {
		return result, callErr
	}

	restoreLogErr := trace("还原占位符")
	var restoreErr error
	if len(answer.JSON) > 0 {
		result.JSON, restoreErr = restoreJSON(session, answer.JSON)
		result.Text = string(result.JSON)
	} else {
		result.Text, restoreErr = session.Restore(answer.Text())
	}
	if err := errors.Join(callErr, restoreLogErr, restoreErr); err != nil {
		return result, err
	}
	if req.Gate == nil {
		if err := trace("过闸门（跳过）"); err != nil {
			return result, err
		}
	} else {
		if err := trace("过闸门"); err != nil {
			return result, err
		}
		if err := req.Gate(ctx, result.Text); err != nil {
			return result, &GateError{Err: err}
		}
	}
	if probing {
		return result, s.recoverProvider(ctx, probe.Provider, config.providers[probe.Provider], config.epochs[probe.Provider])
	}
	return result, nil
}
