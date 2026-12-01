package main

import (
	"time"

	"cv/internal/github"
	"cv/internal/github/fakegh"
	"cv/internal/tasks"
)

// openGitHub 接上第 12 步（GH-01～09）。自检模式不碰真站：起一个本机假 GitHub 接口，收尾时关掉。
func (c *core) openGitHub(queue *tasks.Queue) error {
	apiBase := ""
	if checkMode() {
		fake := fakegh.New()
		apiBase, c.offGitHub = fake.URL+"/", fake.Close
	}
	c.GitHub = github.New(github.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Proposals: c.Cards, Profile: c.Profile,
		Secrets: c.Secrets, Layout: c.DB.Layout, APIBase: apiBase, Now: time.Now, Log: c.Log,
		TestMode: checkMode(),
	})
	for kind, handler := range c.GitHub.CardHandlers() {
		if err := c.Cards.Register(kind, handler); err != nil {
			return err
		}
	}
	return nil
}
