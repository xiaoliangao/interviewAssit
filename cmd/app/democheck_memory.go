package main

// 端到端自检的第 5 步部分：往一次性数据目录里写几条记忆（照原型 r6-memory、r7-memory-conflict 的样子），
// 在「资料 · 记忆」页截图；在页面上选冲突的一项；忘掉一条，确认检索和详情都不再有它（MEM-15、26，MEM-07 的界面）。

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/memory"
)

type demoTools struct {
	note     func(format string, args ...any)
	shoot    func(name string)
	eval     func(script string) (any, error)
	waitText func(text string, within time.Duration) bool
}

func runMemoryDemo(ctx context.Context, win *mygo.Window, t demoTools) {
	store := checkCore.Memory
	now := time.Now()
	day := func(d int) time.Time { return now.AddDate(0, 0, d) }
	md := func(at time.Time) string { return fmt.Sprintf("%d-%d", at.Month(), at.Day()) }
	from, to := day(14), day(20)
	ev := func(kind, ref, quote string, at time.Time) []memory.Evidence {
		return []memory.Evidence{{SourceKind: kind, SourceRef: ref, Quote: quote, At: at}}
	}
	user := memory.Origin{Kind: "user"}
	seeds := []memory.Write{
		{Attr: memory.PrefCompanyExclude, Content: "排除外包岗位", SendForm: "不接受外包岗位", Source: memory.Stated,
			Evidence: ev("conversation_item", "conversation_items/9001", "外包的岗位都不要推给我。", day(-1))},
		{Attr: memory.PrefCity, Content: "城市限北京、上海", SendForm: "意向城市：北京、上海", Source: memory.Stated,
			Evidence: ev("conversation_item", "conversation_items/9002", "只看北京和上海的岗位。", day(-10))},
		{Attr: memory.PrefCompanyLike, Content: "优先大厂和电商", SendForm: "偏好大厂和电商公司", Source: memory.Inferred,
			Evidence: ev("application", "applications/9001", "近两周投递的 5 个岗位里有 4 个是电商公司。", day(-3))},
		{Attr: memory.RecentUnavailable, Content: fmt.Sprintf("%s 至 %s 期末考试，不安排面试", md(from), md(to)),
			SendForm: fmt.Sprintf("%s 至 %s 不便安排", md(from), md(to)), Source: memory.Stated, ValidFrom: &from, ValidTo: &to,
			Evidence: ev("conversation_item", "conversation_items/9003", "下下周期末考试，那周别给我约面试。", day(-2))},
		{Attr: memory.PerfInterview, Content: "紧张时语速偏快", SendForm: "紧张时语速偏快，提醒放慢", Source: memory.Inferred,
			Evidence: ev("mock", "mocks/9001", "回答第 2 题时语速明显加快，有两处没说完整。", day(-5))},
	}
	ids := map[memory.Attr]memory.Outcome{}
	for _, w := range seeds {
		out, err := store.Commit(ctx, w, user)
		if err != nil {
			t.note("写入记忆 %s 失败：%v", w.Attr, err)
			return
		}
		ids[w.Attr] = out
	}
	// 投递记录里看到的「杭州」和你说过的城市不一致：外部观察想推翻你说的，应当记成有争议并出卡片
	conflict, err := store.Commit(ctx, memory.Write{
		Attr: memory.PrefCity, Content: "意向城市加入杭州", SendForm: "意向城市：北京、上海、杭州", Source: memory.Observed,
		Evidence: ev("application", "applications/9002", "投递了蚂蚁集团 · 后端开发 · 杭州", day(-1)),
	}, memory.Origin{Kind: "conversation", ID: 1})
	t.note("## 记忆\n写入 5 条：%v；投递记录里的杭州和你说的城市冲突：%s（卡片 #%d）",
		len(ids) == len(seeds), conflict.Action, conflict.ProposalID)
	if err != nil {
		t.note("写入冲突记忆失败：%v", err)
	}

	visit := func(hash string) {
		_, _ = t.eval(`location.hash = ` + strconv.Quote(hash) + `; await new Promise((r) => setTimeout(r, 800)); return true`)
	}
	_, _ = t.eval(`document.querySelector('[aria-label="收起"]')?.click(); return true`)
	win.SetContentSize(1280, 800)
	time.Sleep(400 * time.Millisecond)
	recent := ids[memory.RecentUnavailable].Memory
	visit("#/profile/memory/" + strconv.FormatInt(recent.FactID, 10))
	shown := t.waitText("期末考试", 3*time.Second) && t.waitText("下下周期末考试", 3*time.Second)
	t.note("记忆页列出并显示证据原话：%v", shown)
	t.shoot("7-memory")

	if conflict.Action == "disputed" {
		visit("#/profile/memory/" + strconv.FormatInt(conflict.Memory.FactID, 10))
		t.shoot("8-memory-conflict")
		_, err := t.eval(`const card = [...document.querySelectorAll("main section button")][0]; card.click(); await new Promise((r) => setTimeout(r, 800)); return card.textContent`)
		after, _ := store.Read(ctx, conflict.Memory.ID)
		t.note("在记忆页选了冲突的第一项：%v；之后这条的状态：%s", err == nil, after.Current.Status)
		t.shoot("9-memory-resolved")
	}

	// 在助手里说「记住……」：助手调 memory.commit，原话核对通过后立即生效（MEM-01）
	send := func(text string) {
		_, _ = t.eval(`const ta = document.querySelector('textarea[placeholder="消息"]');
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
set.call(ta, ` + strconv.Quote(text) + `);
ta.dispatchEvent(new Event("input", { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('button[aria-label="发送"]').click();
return true`)
	}
	_, _ = t.eval(`document.querySelector('[aria-label="打开助手"]').click(); await new Promise((r) => setTimeout(r, 300));
document.querySelector('[aria-label="新对话"]').click(); await new Promise((r) => setTimeout(r, 500)); return true`)
	send("记住：以后只约线上面试。")
	replied := t.waitText("以后只约线上面试。", 8*time.Second) && t.waitText("已记住", 8*time.Second)
	got, _ := store.Search(ctx, memory.Query{Attrs: []memory.Attr{memory.PrefInterview}, Use: memory.UseAssistant})
	stated := len(got) == 1 && got[0].Memory.Source == memory.Stated && got[0].Memory.Status == memory.Active
	t.note("## 在助手里说「记住」\n回答出现：%v；记忆库里多了一条你提供、已生效的「面试只约线上」：%v", replied, stated)
	t.shoot("10-panel-remember")

	// 新开一段对话：「关于你」快照里有你说过的记忆，回答下面能展开看用了哪几条（MEM-19、27）
	_, _ = t.eval(`document.querySelector('[aria-label="新对话"]').click(); await new Promise((r) => setTimeout(r, 500)); return true`)
	send("这周帮我看看有什么岗位")
	answered := t.waitText("收到。你刚才说的是", 8*time.Second) && t.waitText("条记忆", 3*time.Second)
	_, _ = t.eval(`[...document.querySelectorAll('aside[aria-label="助手"] button')].find((b) => b.textContent.includes("条记忆")).click(); await new Promise((r) => setTimeout(r, 800)); return true`)
	listed := t.waitText("面试只约线上", 3*time.Second)
	var aboutYou bool
	if raw, err := os.ReadFile(filepath.Join(demoCheckDir, "requests.jsonl")); err == nil {
		// 第一轮答完后台还会起标题、刷新推荐问题（AGT-32、33），找最近一次助手对话的请求
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			if strings.Contains(lines[i], "你是本机求职助手 Xy。按用户") {
				aboutYou = strings.Contains(lines[i], "关于你的资料") && strings.Contains(lines[i], "面试只约线上")
				break
			}
		}
	}
	t.note("## 「关于你」和用了哪几条\n发给模型的请求里带着「关于你的资料」和刚记住的那条：%v；回答下面出现「用了 N 条记忆」：%v；展开后列出那条：%v", aboutYou, answered, listed)
	t.shoot("11-panel-memories-used")

	// 忘掉一条：立刻查不到、读不到
	perf := ids[memory.PerfInterview].Memory
	if err := store.Forget(ctx, perf.FactID, nil); err != nil {
		t.note("忘掉失败：%v", err)
		return
	}
	hits, _ := store.Search(ctx, memory.Query{Text: "语速", Use: memory.UseAssistant})
	_, readErr := store.Read(ctx, perf.ID)
	t.note("忘掉「紧张时语速偏快」后：检索还能搜到 %d 条；读详情返回已删除：%v", len(hits), errors.Is(readErr, memory.ErrDeleted))
	visit("#/profile/memory")
	gone := !t.waitText("紧张时语速偏快", 1500*time.Millisecond)
	t.note("记忆页不再列出它：%v", gone)
}
