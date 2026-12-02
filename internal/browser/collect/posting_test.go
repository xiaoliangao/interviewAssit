package collect

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"cv/internal/jobs"
)

func TestDetectPlatform(t *testing.T) {
	for _, test := range []struct {
		url, dom, want string
	}{
		{"https://jobs.bytedance.com/campus/position/123/detail", "", jobs.PlatformFeishu},
		{"https://tenant.jobs.feishu.cn/campus/position", "", jobs.PlatformFeishu},
		{"https://example.feishu.cn/hire/123", "", jobs.PlatformFeishu},
		{"https://example.feishu.cn/wiki/123", "", jobs.PlatformOfficial},
		{"https://app.mokahr.com/social-recruitment/example/123#/job/5678", "", jobs.PlatformMoka},
		{"https://example.zhiye.com/position/detail", "", jobs.PlatformBeisen},
		{"https://example.beisen.com/jobs", "", jobs.PlatformBeisen},
		{"https://careers.example.org/jobs", "moka", jobs.PlatformMoka},
		{"https://app.mokahr.com.example.org/jobs", "", jobs.PlatformOfficial},
	} {
		if got := detectPlatform(test.url, test.dom); got != test.want {
			t.Errorf("%s %s = %s，想要 %s", test.url, test.dom, got, test.want)
		}
	}
}

func TestStructuredPosting(t *testing.T) {
	fixture, err := os.ReadFile("../testsite/site/collect/feishu-detail.html")
	if err != nil {
		t.Fatal(err)
	}
	extract := regexp.MustCompile(`(?s)<script type="application/ld\+json">(.+?)</script>`).FindSubmatch(fixture)
	if len(extract) < 2 {
		t.Fatal("夹具缺少 JSON-LD")
	}
	for _, test := range []struct {
		name, url                    string
		data                         document
		platform, id, company, title string
		cities                       []string
		graduation                   []int
	}{
		{"JSON-LD", "https://example.jobs.feishu.cn/campus/position/123456/detail",
			document{JSONLD: []string{"{invalid", string(extract[1])}, Fixed: fixedFields{Type: "校招"}},
			jobs.PlatformFeishu, "example:123456", "示例科技", "后端开发工程师", []string{"北京", "上海"}, []int{2027}},
		{"固定字段", "https://app.mokahr.com/social-recruitment/example/987#/job/b9",
			document{Fixed: fixedFields{Company: "示例网络", Title: "实习工程师", City: "杭州、上海", Type: "实习",
				Deadline: "2031年12月31日", ID: "MOKA-72", JD: "欢迎 2027、2028 届同学申请"}},
			jobs.PlatformMoka, "example:b9", "示例网络", "实习工程师", []string{"杭州", "上海"}, []int{2027, 2028}},
		{"官网无编号", "https://example.org/career",
			document{Fixed: fixedFields{Company: "示例网络", Title: "工程师", City: "南京", Deadline: "2031-12-31", JD: "处理服务端故障"}},
			jobs.PlatformOfficial, "", "示例网络", "工程师", []string{"南京"}, nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, ok := structuredPosting(test.url, test.data)
			if !ok || got.Platform != test.platform || got.ExternalID != test.id || got.Company != test.company ||
				got.Title != test.title || got.Detail != jobs.Full || got.Deadline != deadlineFrom("2031-12-31") ||
				!reflect.DeepEqual(got.Fields.Cities, test.cities) || !reflect.DeepEqual(got.Fields.Graduation, test.graduation) ||
				strings.Contains(got.JD, "隐藏内容") {
				t.Fatalf("%+v fields=%+v", got, got.Fields)
			}
		})
	}
}

func TestExtractedEvidence(t *testing.T) {
	text := "示例研究院 招聘平台开发工程师\n北京、上海\n工作内容：系统维护"
	for _, test := range []struct {
		name, company, title, city string
		valid                      bool
	}{
		{"符合原文", "示例研究院", "平台开发工程师", "北京", true},
		{"可缺城市", "示例研究院", "平台开发工程师", "", true},
		{"编造公司", "示例公司", "平台开发工程师", "北京", false},
		{"编造标题", "示例研究院", "后端工程师", "北京", false},
		{"编造城市", "示例研究院", "平台开发工程师", "深圳", false},
		{"空标题", "示例研究院", "", "北京", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			err := verifyExtracted(text, jobs.Posting{Company: test.company, Title: test.title, City: test.city})
			if test.valid && err != nil || !test.valid && !errors.Is(err, jobs.ErrNotJobPage) {
				t.Fatal(err)
			}
		})
	}
}

func TestCheckState(t *testing.T) {
	now := time.Date(2027, 3, 1, 16, 30, 0, 0, time.UTC)
	for _, test := range []struct {
		name string
		data document
		want jobs.CheckState
	}{
		{"下线", document{StatusText: "该职位已下线"}, jobs.CheckClosed},
		{"关闭", document{DocumentTitle: "职位已关闭"}, jobs.CheckClosed},
		{"不存在", document{Text: "该职位不存在"}, jobs.CheckClosed},
		{"已停止招聘", document{Text: "招聘\n该职位停止招聘。"}, jobs.CheckClosed},
		{"HTTP 404", document{HTTPStatus: 404}, jobs.CheckClosed},
		{"HTTP 410", document{HTTPStatus: 410}, jobs.CheckClosed},
		{"默认错误页", document{Text: "404 page not found"}, jobs.CheckClosed},
		{"单次服务器错误", document{HTTPStatus: 503}, ""},
		{"限流", document{HTTPStatus: 429}, ""},
		{"未读到页面", document{}, ""},
		{"空白响应", document{HTTPStatus: 200}, ""},
		{"站点明确报错", document{HTTPStatus: 200, StatusText: "页面暂时不可用"}, jobs.CheckUnreachable},
		{"正文提及报错", document{Text: "处理页面暂时不可用的情况"}, jobs.CheckOK},
		{"并非状态", document{Text: "系统及时显示「职位已下线」提示"}, jobs.CheckOK},
		{"过期", document{Text: "网申公告", Fixed: fixedFields{Deadline: "2027-03-01"}}, jobs.CheckDeadline},
		{"进行中", document{Text: "网申公告", Fixed: fixedFields{Deadline: "2027-03-02"}}, jobs.CheckOK},
		{"JSON-LD 截止", document{Text: "网申公告", JSONLD: []string{`{"@type":"JobPosting","validThrough":"2027-03-02T00:01:00+08:00"}`}}, jobs.CheckDeadline},
		{"非法日期", document{Text: "网申公告", Fixed: fixedFields{Deadline: "2027-02-31"}}, jobs.CheckOK},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got, err := checkState(test.data, now); got != test.want || (err != nil) != (test.want == "") {
				b, _ := json.Marshal(test.data)
				t.Errorf("%s = %q，%v，想要 %q", b, got, err, test.want)
			}
		})
	}
}

func TestLooksLikeJob(t *testing.T) {
	for _, test := range []struct {
		url  string
		want bool
	}{
		{"https://jobs.bytedance.com/campus/position/708855898/detail", true},
		{"https://app.mokahr.com/campus-recruitment/example/225#/job/72421", true},
		{"https://example.zhiye.com/position/detail?jobId=BS-300", true},
		{"https://www.zhipin.com/job_detail/example123~.html", true},
		{"https://jobs.bytedance.com/campus/position", false},
		{"https://www.zhipin.com/web/geek/jobs?query=Go", false},
		{"http://jobs.bytedance.com/campus/position/708855898/detail", false},
	} {
		if got := LooksLikeJob(test.url); got != test.want {
			t.Errorf("%s = %t，想要 %t", test.url, got, test.want)
		}
	}
}
