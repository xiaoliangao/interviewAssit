package jobs

import "testing"

func TestNormalizeURL(t *testing.T) {
	for _, test := range []struct{ raw, want string }{
		{" https://ATS.Example.COM/jobs/a/?utm_source=x&spm=x&from=a&share=1&b=2&a=1#info ", "https://ats.example.com/jobs/a?a=1&b=2"},
		{"http://example.com:8080////?UTM_campaign=x", "http://example.com:8080"},
		{"https://example.com/a%2Fb/?b=2&role=b&role=a&role=a", "https://example.com/a%2Fb?b=2&role=a&role=a&role=b"},
		{"https://example.com/a%2F", "https://example.com/a%2F"},
		{"https://example.com/a?source=engineering&share_source=mail&jobId=88", "https://example.com/a?jobId=88&source=engineering"},
		{"/jobs/1", ""},
		{"ftp://example.com/jobs/1", ""},
		{"https://user@example.com/jobs/1", ""},
		{"https://example.com/jobs/1?query=%no", ""},
	} {
		t.Run(test.raw, func(t *testing.T) {
			got, err := normalizeURL(test.raw)
			if got != test.want || (err != nil) != (test.want == "") {
				t.Fatalf("normalizeURL = %q, %v; want %q", got, err, test.want)
			}
		})
	}
}

func TestNormalizeCompany(t *testing.T) {
	for _, test := range []struct{ name, want string }{
		{"Ｂｙｔｅ Ｄａｎｃｅ（中国）股份有限公司", "字节跳动"},
		{"抖音集团", "字节跳动"},
		{"飞书", "字节跳动"},
		{"字节跳动科技集团股份有限公司", "字节跳动"},
		{"腾讯科技（深圳）有限公司", "腾讯"},
		{"微信", "腾讯"},
		{"大众点评集团", "美团"},
		{"阿里云(北京)科技有限公司", "阿里巴巴"},
		{"京东物流有限公司", "京东"},
		{"Baidu", "百度"},
		{"ＰＤＤ", "拼多多"},
		{"Ｔｅｍｕ", "拼多多"},
		{"蚂蚁集团", "蚂蚁"},
		{"菜鸟科技有限公司", "菜鸟"},
		{"  Ｅｘａｍｐｌｅ (上海市) 股份有限公司 ", "example"},
		{"示例（研究院）有限公司", "示例(研究院)"},
		{"Example Co., Ltd.", "example"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := NormalizeCompany(test.name); got != test.want {
				t.Fatalf("NormalizeCompany = %q; want %q", got, test.want)
			}
		})
	}
}
