package browser

import (
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
)

type Sessions struct {
	Boss   *mygo.Session
	Jobs   *mygo.Session
	Normal *mygo.Session
}

func NewSessions() Sessions { return sessions("cv") }

// EphemeralSessions 的三个会话只在内存里，App 退出即丢：换了数据目录（CV_DATA_DIR、自检、生成绑定）时用，
// 不读写正式数据目录的登录态，也不在本机留下浏览数据。
// 12-01 补：会话按名字存在 App 级别，换数据目录隔不开；临时数据目录的 App 曾用正式的 BOSS 会话补跑了当天的采集。
func EphemeralSessions() Sessions {
	return Sessions{Boss: mygo.NewEphemeralSession(), Jobs: mygo.NewEphemeralSession(), Normal: mygo.NewEphemeralSession()}
}

// ProbeSessions 将夹具的 Cookie 与实际账号隔开，name 在两次启动间保持一致。
func ProbeSessions(name string) Sessions { return sessions("cv-step1-" + name) }

func sessions(name string) Sessions {
	return Sessions{
		Boss:   mygo.NewSession(name + "-boss"),
		Jobs:   mygo.NewSession(name + "-jobs"),
		Normal: mygo.NewSession(name + "-normal"),
	}
}

func (s Sessions) get(kind SessionKind) (*mygo.Session, error) {
	var session *mygo.Session
	switch kind {
	case SessionBoss:
		session = s.Boss
	case SessionJobs:
		session = s.Jobs
	case SessionNormal:
		session = s.Normal
	default:
		return nil, errors.New("未知的浏览器会话")
	}
	if session == nil {
		return nil, errors.New("浏览器会话未初始化")
	}
	return session, nil
}

func (s Sessions) ClearSession(kind SessionKind) error {
	session, err := s.get(kind)
	if err != nil {
		return err
	}
	return session.ClearData(mygo.SiteDataAll)
}

func CheckOS(version string) error {
	parts := strings.Split(strings.TrimSpace(version), ".")
	major, err := strconv.Atoi(parts[0])
	if err != nil || major < 1 {
		return errors.New("无法识别 macOS 版本")
	}
	for _, part := range parts[1:] {
		number, err := strconv.Atoi(part)
		if err != nil || number < 0 {
			return errors.New("无法识别 macOS 版本")
		}
	}
	if major < 14 {
		return errors.New("macOS 14 以下，登录状态不能保存，关掉 App 后需要重新登录")
	}
	return nil
}

func OSVersion() (string, error) {
	version, err := exec.Command("sw_vers", "-productVersion").Output()
	if err != nil {
		return "", fmt.Errorf("读取 macOS 版本失败：%w", err)
	}
	return strings.TrimSpace(string(version)), nil
}
