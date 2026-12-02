package main

import (
	"fmt"
	"os"

	"cv/internal/tasks"
)

type faultPoint string

func faultFromEnv(testMode bool) faultPoint {
	if testMode {
		return faultPoint(os.Getenv("CV_FAULT"))
	}
	return ""
}

func (p faultPoint) hook() func(string) error {
	if p == "" {
		return nil
	}
	return func(name string) error {
		if name != string(p) {
			return nil
		}
		fmt.Fprintln(os.Stderr, "CV_FAULT", name)
		self, err := os.FindProcess(os.Getpid())
		if err != nil {
			return err
		}
		return self.Kill()
	}
}

func (p faultPoint) taskHook() func(string, tasks.Task) error {
	hit := p.hook()
	if hit == nil {
		return nil
	}
	return func(name string, _ tasks.Task) error { return hit(name) }
}
