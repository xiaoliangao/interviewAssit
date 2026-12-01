package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/testsite"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/tasks"
	"github.com/egoist/mygo"
)

func runStep9B() error {
	dir, err := os.MkdirTemp("", "cv-step9-boss-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	mygo.App.SetName("CV-Step9-BOSS-Probe")
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.OnWindowAllClosed(func() {})
	done := make(chan error, 1)
	mygo.App.WhenReady(func() {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			done <- bossChatProbe(ctx, dir)
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	default:
		return errors.New("BOSS 验证结束前窗口已退出")
	}
}

func bossChatProbe(ctx context.Context, dir string) error {
	fixture := testsite.New()
	defer fixture.Close()
	db, err := store.Open(ctx, dir)
	if err != nil {
		return err
	}
	defer db.Close()
	queue := tasks.New(db, tasks.Options{})
	book := outward.New(outward.Deps{DB: db, Queue: queue})
	sessions := browser.ProbeSessions("step9-boss")
	client := boss.New(boss.Deps{Open: sessions.OpenHidden, Gate: collectProbeGate{}, TestMode: true})
	root := fixture.URL + "/collect/B-chat.html?case="
	if err := probeBossChatActions(ctx, client, book, queue, root); err != nil {
		return err
	}
	for name, kind := range map[string]string{"quota": "quota", "limit": "quota", "slider": "slider", "captcha": "captcha", "restricted": "captcha"} {
		p, release, err := client.OpenChat(ctx, root+name)
		if err == nil {
			_, err = client.Read(ctx, p, "fixture-thread")
		}
		if release != nil {
			release()
		}
		var block *browser.BlockedError
		if !errors.As(err, &block) || block.Kind != kind {
			return fmt.Errorf("APP-24 %s 未暂停：%w", name, err)
		}
	}
	fmt.Println("PASS APP-24 平台次数、滑块、图形验证与受限提示")
	return nil
}

func probeBossChatActions(ctx context.Context, client *boss.Client, book *outward.Service, queue *tasks.Queue, root string) error {
	text := boss.Content{Kind: boss.ChatText, Text: "您好，期待进一步交流。"}
	pdf := boss.Content{Kind: boss.ChatResume, VersionID: 7, Bytes: []byte("%PDF-1.7\n%%EOF")}
	image := boss.Content{Kind: boss.ChatImage, VersionID: 7, Bytes: []byte("\x89PNG\r\n\x1a\n")}
	for _, check := range []struct {
		mode    string
		content boss.Content
		kind    outward.Kind
		state   outward.State
		delta   int
	}{
		{"normal", text, outward.Greet, outward.Confirmed, 1},
		{"zero", text, outward.Greet, outward.Unknown, 0},
		{"two", text, outward.Greet, outward.Unknown, 2},
		{"late_reply", text, outward.Greet, outward.Failed, 0},
		{"normal", pdf, outward.SendResume, outward.Confirmed, 1},
		{"account", pdf, outward.SendResume, outward.Confirmed, 1},
		{"normal", image, outward.SendResume, outward.Confirmed, 1},
	} {
		var outcome error
		queue.Register("probe.boss_chat", func(ctx context.Context, task tasks.Task) error {
			outcome = func() error {
				p, release, err := client.OpenChat(ctx, root+check.mode)
				if err != nil {
					return err
				}
				defer release()
				threads, err := client.Threads(ctx, p)
				if err != nil || len(threads) != 1 {
					return fmt.Errorf("未读到唯一会话：%w", err)
				}
				before, err := client.Read(ctx, p, threads[0].Key)
				if err != nil {
					return err
				}
				payload, _ := json.Marshal(map[string]int64{"resume_version_id": check.content.VersionID})
				a, err := book.Reserve(ctx, outward.Intent{
					Kind: check.kind, TargetRef: "fixture:" + check.mode + ":" + check.content.Kind, Payload: payload, TraceID: task.TraceID,
				})
				if err != nil {
					return err
				}
				// 核对异常前后的条数，夹具没有真实招聘方。
				delta := 0
				a, runErr := book.Run(ctx, a.ID, task, func(ctx context.Context, a outward.Action) error {
					return client.Send(ctx, p, before, check.content, a)
				}, func(ctx context.Context, _ outward.Action) (json.RawMessage, bool, error) {
					after, err := client.Read(ctx, p, before.ThreadKey)
					for _, row := range after.Messages {
						if row.Direction == "out" {
							delta++
						}
					}
					return json.RawMessage(`{"own_messages":1}`), delta == 1, err
				})
				if delta != check.delta || a.State != check.state {
					return fmt.Errorf("BOSS %s/%s 读回 %d 条，记账 %s：%w", check.mode, check.content.Kind, delta, a.State, runErr)
				}
				return nil
			}()
			return nil
		})
		if _, err := queue.Enqueue(ctx, tasks.Spec{Kind: "probe.boss_chat"}); err != nil {
			return err
		}
		if ran, err := queue.RunOne(ctx); err != nil || !ran {
			return fmt.Errorf("未取得 BOSS 聊天夹具任务：%w", err)
		}
		if outcome != nil {
			return outcome
		}
		fmt.Println("PASS BOSS", check.mode, check.content.Kind, check.state)
	}
	p, release, err := client.OpenChat(ctx, root+"locked")
	if err != nil {
		return err
	}
	defer release()
	before, err := client.Read(ctx, p, "fixture-thread")
	if err != nil {
		return err
	}
	if !before.ImageLocked || !errors.Is(client.Stage(ctx, p, before, image), boss.ErrImageLocked) {
		return errors.New("APP-40 对方回复前未拦截简历图")
	}
	if err := client.Stage(ctx, p, before, text); err != nil {
		return err
	}
	after, err := client.Read(ctx, p, before.ThreadKey)
	if err != nil || len(after.Messages) != 0 {
		return fmt.Errorf("级别 1 填写后出现已发消息：%w", err)
	}
	fmt.Println("PASS APP-23/40 填写停在发送前，对方回复前不发图片")
	return nil
}
