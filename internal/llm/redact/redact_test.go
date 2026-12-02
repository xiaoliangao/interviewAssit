package redact

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"reflect"
	"strings"
	"sync"
	"testing"
)

type memoryStore struct {
	mu     sync.Mutex
	rows   map[Scope][]Entry
	onSave func() error
}

func (m *memoryStore) Load(_ context.Context, scope Scope) ([]Entry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Entry(nil), m.rows[scope]...), nil
}

func (m *memoryStore) Save(_ context.Context, scope Scope, entry Entry) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, row := range m.rows[scope] {
		if row.Token == entry.Token {
			return errors.New("token already saved")
		}
	}
	if m.onSave != nil {
		if err := m.onSave(); err != nil {
			return err
		}
	}
	m.rows[scope] = append(m.rows[scope], entry)
	return nil
}

type memoryRegistry map[string]string

func (m memoryRegistry) Values(context.Context) (map[string]string, error) { return m, nil }

type memorySealer struct{ cipher.AEAD }

func (m memorySealer) Seal(plain []byte) ([]byte, error) {
	return m.AEAD.Seal(nil, nil, plain, nil), nil
}

func (m memorySealer) Open(sealed []byte) ([]byte, error) {
	return m.AEAD.Open(nil, nil, sealed, nil)
}

func fixture(t *testing.T) (*memoryStore, memoryRegistry, memorySealer, Options) {
	t.Helper()
	block, err := aes.NewCipher(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		t.Fatal(err)
	}
	return &memoryStore{rows: make(map[Scope][]Entry)}, memoryRegistry{
		"profile.name":        "金丝雀甲",
		"profile.name_pinyin": "Jin Si Que Jia",
		"profile.phone":       "199 0000 0001",
		"profile.email":       "canary@example.invalid",
		"profile.homepage":    "https://example.invalid/~username",
		"username":            "username",
	}, memorySealer{aead}, Options{
		Schools:       []string{"示例学院", "示院"},
		Organizations: []string{"样例公司", "样司"},
		PersonalHosts: []string{"home.example.invalid"},
	}
}

func openTest(t *testing.T, scope Scope, store Store, registry Registry, sealer Sealer, options Options) *Session {
	t.Helper()
	session, err := Open(t.Context(), scope, store, registry, sealer, options)
	if err != nil {
		t.Fatal(err)
	}
	return session
}

func maskTest(t *testing.T, session *Session, text string) string {
	t.Helper()
	masked, err := session.Mask(t.Context(), text)
	if err != nil {
		t.Fatal(err)
	}
	return masked
}

func TestLabeledWebsite(t *testing.T) {
	store, _, sealer, _ := fixture(t)
	for i, tc := range []struct{ text, want string }{
		{"网站 example-person.example", "网站 ⟦ACCOUNT_1⟧"},
		{"个人网站：https://example-person.example/path", "个人网站：⟦ACCOUNT_1⟧"},
		{"主页　example-person.example", "主页　⟦ACCOUNT_1⟧"},
		{"网站https://例子.中国/作品", "网站⟦ACCOUNT_1⟧"},
		{"网站：\nhttps://example-person.example", "网站：\n⟦ACCOUNT_1⟧"},
		{"博客: example-person.example", "博客: ⟦ACCOUNT_1⟧"},
		{"Blog example-person.example", "Blog ⟦ACCOUNT_1⟧"},
		{"Website: https://example-person.example/a?q=b", "Website: ⟦ACCOUNT_1⟧"},
		{"HOMEPAGE = example-person.example", "HOMEPAGE = ⟦ACCOUNT_1⟧"},
		{"项目地址 https://example-project.example/foo/bar", "项目地址 https://example-project.example/foo/bar"},
		{"项目地址 github.com/foo/bar", "项目地址 github.com/⟦ACCOUNT_1⟧/bar"},
	} {
		t.Run(tc.text, func(t *testing.T) {
			session := openTest(t, Scope{ScopeTask, int64(i + 1)}, store, memoryRegistry{}, sealer, Options{})
			if got := maskTest(t, session, tc.text); got != tc.want {
				t.Errorf("脱敏得到 %q，期望 %q", got, tc.want)
			}
		})
	}
}

func TestMaskFamilies(t *testing.T) {
	store, registry, sealer, options := fixture(t)
	scope := Scope{ScopeConversation, 1}
	for _, tc := range []struct {
		text, want string
	}{
		{"金丝雀甲", "⟦NAME_1⟧"},
		{"姓名：金丝雀甲", "姓名：⟦NAME_1⟧"},
		{"金＊", "⟦NAME_2⟧"},
		{"张*，欧阳＊＊", "⟦NAME_3⟧，⟦NAME_4⟧"},
		{"Jin Si Que Jia", "⟦NAME_5⟧"},
		{"人名：Jīnsīquè-Jiǎ", "人名：⟦NAME_6⟧"},
		{"prefixJinSiQueJia JinSiQueJia_suffix", "prefixJinSiQueJia JinSiQueJia_suffix"},
		{"199 0000 0001", "⟦PHONE_1⟧"},
		{"＋８６（１９９）００００－０００１", "⟦PHONE_2⟧"},
		{"19​9‑0000‑0001", "⟦PHONE_3⟧"},
		{"199****0001", "⟦PHONE_4⟧"},
		{"＋８６ １９９＊＊＊０００１", "⟦PHONE_5⟧"},
		{"138****5678", "⟦PHONE_6⟧"},
		{"HR 电话：+86 138-1234-5678", "HR 电话：⟦PHONE_7⟧"},
		{"canary@example.invalid", "⟦EMAIL_1⟧"},
		{"c＊＊＊＠ＥＸＡＭＰＬＥ．ＩＮＶＡＬＩＤ", "⟦EMAIL_2⟧"},
		{"CANARY [at] EXAMPLE [.] INVALID", "⟦EMAIL_3⟧"},
		{"c***@***", "⟦EMAIL_4⟧"},
		{"证件号：00000019900101001X", "证件号：⟦ID_1⟧"},
		{"００００００－１９９０＊＊＊＊００１Ｘ", "⟦ID_2⟧"},
		{"000000-900101-001", "⟦ID_3⟧"},
		{"https://github.com/username/project", "https://github.com/⟦ACCOUNT_1⟧/project"},
		{"username.github.io/notes", "⟦ACCOUNT_1⟧.github.io/notes"},
		{"https://example.invalid/~username", "⟦ACCOUNT_2⟧"},
		{"home.example.invalid/notes", "⟦ACCOUNT_3⟧"},
		{"从示例学院去样司", "从⟦SCHOOL_1⟧去⟦ORG_1⟧"},
		{"示院与样例公司", "⟦SCHOOL_2⟧与⟦ORG_2⟧"},
		{"联系人：示例乙，测试通知", "联系人：⟦NAME_7⟧，测试通知"},
		{"会议号：000 012 345", "会议号：⟦MEETING_1⟧"},
		{"https://meet.google.com/abc-defg-hij", "⟦MEETING_2⟧"},
		{"个人主页：https://blog.example.invalid/self", "个人主页：⟦ACCOUNT_4⟧"},
		{"金丝＊＊ 和 金 丝 雀 甲", "⟦NAME_8⟧ 和 ⟦NAME_9⟧"},
		{"١٩٩ ٠٠٠٠ ٠٠٠١", "⟦PHONE_8⟧"},
		{"li := 12; he := fromEnglish(1)", "li := 12; he := fromEnglish(1)"},
		{"name: he", "name: he"},
		{"he lives in an ordinary city", "he lives in an ordinary city"},
		{"2026-11-30 12:30，¥12,345.00 和 1.25 万元", "2026-11-30 12:30，¥12,345.00 和 1.25 万元"},
	} {
		t.Run(tc.want, func(t *testing.T) {
			session := openTest(t, scope, store, registry, sealer, options)
			if got := maskTest(t, session, tc.text); got != tc.want {
				t.Fatalf("Mask(%q) = %q, want %q", tc.text, got, tc.want)
			}
			got, err := session.Restore(tc.want)
			if err != nil || got != tc.text {
				t.Fatalf("Restore(%q) = %q, %v", tc.want, got, err)
			}
		})
	}

	entries, _ := store.Load(t.Context(), scope)
	for _, entry := range entries {
		switch entry.Token {
		case "⟦NAME_1⟧", "⟦NAME_5⟧", "⟦PHONE_1⟧", "⟦EMAIL_1⟧", "⟦ACCOUNT_1⟧", "⟦ACCOUNT_2⟧":
			if entry.RegistryKey == "" || entry.Plain != "" || len(entry.Sealed) != 0 {
				t.Fatalf("%s 必须只存登记键", entry.Token)
			}
		default:
			if isPublic(entry.Category) {
				if entry.Plain == "" || entry.RegistryKey != "" || len(entry.Sealed) != 0 {
					t.Fatalf("%s 必须只存公开原文", entry.Token)
				}
			} else if len(entry.Sealed) == 0 || entry.Plain != "" || entry.RegistryKey != "" {
				t.Fatalf("%s 必须只存密文", entry.Token)
			}
		}
	}
}

func TestData07GeneratedRoundTrip(t *testing.T) {
	store, registry, sealer, options := fixture(t)
	scope := Scope{ScopeInterview, 7}
	for index := range 100 {
		rng := rand.New(rand.NewPCG(uint64(index), 274378))
		last := rng.IntN(10000)
		format := []string{"199****%04d", "199-****-%04d", "＋８６ １９９＊＊＊＊%04d"}[rng.IntN(3)]
		phone := fmt.Sprintf(format, last)
		email := fmt.Sprintf("case-%x@example.invalid", rng.Uint64())
		input := fmt.Sprintf("金丝雀甲，%s；%s。从示院到样司。复述：%s", phone, email, phone)

		session := openTest(t, scope, store, registry, sealer, options)
		masked := maskTest(t, session, input)
		if strings.Contains(masked, phone) || strings.Contains(masked, email) || strings.Contains(masked, "金丝雀甲") {
			t.Fatalf("生成用例 %d 含有未遮盖的身份信息", index)
		}
		phoneToken := maskTest(t, session, phone)
		if strings.Count(masked, phoneToken) != 2 {
			t.Fatalf("生成用例 %d 的重复值编号不一致", index)
		}
		restarted := openTest(t, scope, store, registry, sealer, options)
		restored, err := restarted.Restore(masked)
		if err != nil || restored != input || maskTest(t, restarted, input) != masked {
			t.Fatalf("生成用例 %d 重启后往返或编号不一致：%v", index, err)
		}
	}
	other := openTest(t, Scope{ScopeTask, scope.ID}, store, registry, sealer, options)
	if got := maskTest(t, other, "令示院"); got != "令⟦SCHOOL_1⟧" {
		t.Fatalf("另一个范围的编号没有独立分配：%q", got)
	}
	if got := maskTest(t, other, "样例公司"); got != "⟦ORG_1⟧" {
		t.Fatalf("另一个范围的编号没有独立分配：%q", got)
	}
}

func TestConcurrentScopeAndRegistryChange(t *testing.T) {
	store, registry, sealer, options := fixture(t)
	scope := Scope{ScopeInterview, 1}
	first := openTest(t, scope, store, registry, sealer, options)
	second := openTest(t, scope, store, registry, sealer, options)
	current := "199 0000 0001"
	historical := "１９９＊＊＊＊０００１"
	var wg sync.WaitGroup
	got := make([]string, 2)
	for index, session := range []*Session{first, second} {
		wg.Go(func() {
			var err error
			got[index], err = session.Mask(t.Context(), current+"；"+historical)
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if got[0] != "⟦PHONE_1⟧；⟦PHONE_2⟧" || got[1] != got[0] {
		t.Fatalf("并行会话没有复用编号：%q", got)
	}
	registry["profile.phone"] = "138 0000 0000"
	restarted := openTest(t, scope, store, registry, sealer, options)
	restored, err := restarted.Restore(got[0])
	if err != nil || restored != registry["profile.phone"]+"；"+historical {
		t.Fatalf("修改登记后，引用应跟随登记值，密文应保留历史写法：%q, %v", restored, err)
	}
}

func TestTokensAndTools(t *testing.T) {
	store, registry, sealer, options := fixture(t)
	session := openTest(t, Scope{ScopeTask, 1}, store, registry, sealer, options)
	maskTest(t, session, "金丝雀甲、样司、示院")
	for _, tc := range []struct {
		in, want string
		unknown  bool
	}{
		{"普通 [NAME_1] 和 NAME_1", "普通 [NAME_1] 和 NAME_1", false},
		{"⟦NAME_1⟧ ⟦NAME_999⟧ ⟦name_1⟧ ⟦ORG_01⟧ ⟦NAME_ ⟦ORG_1⟧", "金丝雀甲 ⟦NAME_999⟧ ⟦name_1⟧ ⟦ORG_01⟧ ⟦NAME_ 样司", true},
	} {
		got, err := session.Restore(tc.in)
		if got != tc.want || errors.Is(err, ErrUnknownPlaceholder) != tc.unknown {
			t.Errorf("Restore(%q) = %q, %v", tc.in, got, err)
		}
	}

	for _, tc := range []struct {
		in, want string
		target   ToolDestination
		err      error
	}{
		{`{"where":[{"⟦NAME_1⟧":"⟦NAME_1⟧＠⟦ORG_1⟧"}],"n":9007199254740993}`, `{"n":9007199254740993,"where":[{"金丝雀甲":"金丝雀甲＠样司"}]}`, LocalTool, nil},
		{`{"query":"⟦ORG_1⟧ ⟦SCHOOL_1⟧"}`, `{"query":"样司 示院"}`, ExternalTool, nil},
		{`{"url":"https://example.invalid/?q=\u27e6NAME_1\u27e7"}`, "", ExternalTool, ErrExternalIdentity},
		{`{"filters":[{"⟦PHONE_42⟧":true}]}`, "", ExternalTool, ErrExternalIdentity},
		{`{"query":"⟦ORG_42⟧"}`, "", ExternalTool, ErrUnknownPlaceholder},
		{`{"query":"⟦NAME_"}`, "", ExternalTool, ErrUnknownPlaceholder},
		{`{"⟦ORG_1⟧":1,"样司":2}`, "", LocalTool, ErrInvalidToolArguments},
		{`{"q":"⟦NAME_1⟧","q":"公开词"}`, "", ExternalTool, ErrExternalIdentity},
		{`{"q":1,"q":2}`, "", LocalTool, ErrInvalidToolArguments},
		{`{"query":"⟦NAME_42⟧"}`, "", LocalTool, ErrUnknownPlaceholder},
		{`{"q":true} {}`, "", LocalTool, ErrInvalidToolArguments},
	} {
		got, err := session.PrepareToolArgs(json.RawMessage(tc.in), tc.target)
		if !errors.Is(err, tc.err) || string(got) != tc.want {
			t.Errorf("PrepareToolArgs(%s) = %s, %v, want %s, %v", tc.in, got, err, tc.want, tc.err)
		}
	}
}

func TestLogCodeAndVoiceMask(t *testing.T) {
	store, registry, sealer, options := fixture(t)
	logMask, err := NewLogMasker(t.Context(), registry, options)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mask  func(string) string
		in    string
		clear []string
	}{
		{MaskForLog, `{"name":"金丝雀甲","phone":"199 0000 0001","email":"canary@example.invalid"}`, []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid"}},
		{MaskForLog, "金** ＋８６ １９９＊×＊×０００１；c•••＠example．invalid", []string{"金**", "＋８６ １９９＊×＊×０００１", "c•••＠example．invalid"}},
		{logMask, "金丝雀甲说了 JIN SI QUE JIA", []string{"金丝雀甲", "JIN SI QUE JIA"}},
		{MaskForLog, "API_KEY=example-test-key Authorization: Bearer example-test-token", []string{"example-test-key", "example-test-token"}},
	} {
		got := tc.mask(tc.in)
		for _, clear := range tc.clear {
			if strings.Contains(got, clear) || !strings.Contains(got, "[已脱敏]") {
				t.Errorf("日志保留了应打码的字符串：%q", got)
			}
		}
	}
	scope := Scope{ScopeInterview, 1}
	session := openTest(t, scope, store, registry, sealer, options)
	code := "li := he // 金丝雀甲 https://github.com/username/project"
	if got, err := session.MaskCode(t.Context(), code); err != nil || got != "li := he // 金丝雀甲 https://github.com/⟦ACCOUNT_1⟧/project" {
		t.Fatalf("MaskCode = %q, %v", got, err)
	}
	failure := errors.New("可以含身份原文的底层错误")
	store.onSave = func() error { return failure }
	var reported []error
	voice := session.Voice(t.Context(), func(err error) { reported = append(reported, err) })
	if got := voice.Mask("199 0000 0001"); got != "[脱敏失败]" {
		t.Fatalf("保存失败时语音接口应返回固定提示：%q", got)
	}
	if got := voice.Restore("⟦ACCOUNT_1⟧、⟦NAME_9⟧"); got != "username、⟦NAME_9⟧" {
		t.Fatalf("语音接口应保留未知占位符：%q", got)
	}
	if len(reported) != 2 || !errors.Is(reported[0], failure) || !errors.Is(reported[1], ErrUnknownPlaceholder) {
		t.Fatalf("未收到预期的语音错误：%v", reported)
	}
	if strings.Contains(reported[0].Error(), failure.Error()) {
		t.Fatal("上报的错误包含底层原文")
	}
	entries, _ := store.Load(t.Context(), scope)
	if len(entries) != 1 || !reflect.DeepEqual(entries[0], Entry{Token: "⟦ACCOUNT_1⟧", Category: "ACCOUNT", RegistryKey: "username"}) {
		t.Fatalf("失败的保存留下了占位符：%v", entries)
	}
}
