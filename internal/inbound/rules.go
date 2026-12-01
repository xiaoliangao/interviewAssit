package inbound

import (
	"net/url"
	"regexp"
	"strings"

	"golang.org/x/net/publicsuffix"

	"cv/internal/followup"
)

type atsProvider struct {
	name    string
	domains []string
}

var atsProviders = []atsProvider{
	{"Moka", []string{"mokahr.com"}},
	{"北森", []string{"beisen.com", "italent.cn"}},
	{"飞书招聘", []string{"jobs.feishu.cn", "hire.feishu.cn", "jobs.larkoffice.com", "ats.larksuite.com"}},
	{"牛客", []string{"nowcoder.com"}},
	{"Workday", []string{"myworkdayjobs.com", "myworkday.com"}},
	{"Greenhouse", []string{"greenhouse.io", "greenhouse-mail.io"}},
	{"Lever", []string{"lever.co", "lever-mail.com"}},
	{"SmartRecruiters", []string{"smartrecruiters.com"}},
}

var recruitingWords = regexp.MustCompile(`(?i)面试(?:邀请|通知|安排|时间|结果)|(?:邀约|邀请|安排|参加|通过|感谢).{0,12}面试|初试|复试|终面|笔试(?:邀请|通知|安排)|(?:参加|邀请|完成).{0,8}(?:笔试|测评)|在线测评|录用(?:通知|意向)|入职通知|校招|校园招聘|社会招聘|实习招聘|招聘(?:流程|进度|岗位|团队|专员)|投递(?:简历|成功|结果)|候选人|求职申请|简历(?:已收|筛选|未通过)|\bstage of (?:the )?recruitment\b|\b(?:your|job|internship|employment) application\b|\binterview (?:invitation|schedule|availability|process|feedback)\b|\b(?:schedule|invite you|round) .{0,24}\binterview\b|\b(?:job|employment|internship) offer\b|\boffer letter\b|\brecruiting (?:team|process)\b|\bonline assessment\b`)
var forwardingNoise = regexp.MustCompile(`(?i)^(?:newsletter|(?:每周|每日)(?:招聘|岗位|实习)[简周日报]|招聘(?:周报|信息汇总)|岗位订阅|job alerts?|招聘广告|职位推荐)`)
var noReplyName = regexp.MustCompile(`(?i)^(?:no[._-]?reply|do[._-]?not[._-]?reply|non[._-]?reply)(?:[._+\-0-9].*)?$`)

func senderDomain(address string) string {
	_, domain, _ := strings.Cut(address, "@")
	return strings.TrimSuffix(strings.ToLower(domain), ".")
}

func domainWithin(domain, parent string) bool {
	return domain == parent || strings.HasSuffix(domain, "."+parent)
}

func atsDomain(domain string) bool {
	for _, provider := range atsProviders {
		for _, entry := range provider.domains {
			if domainWithin(domain, entry) {
				return true
			}
		}
	}
	return false
}

func companyDomains(urls []string) map[string]bool {
	domains := make(map[string]bool)
	for _, address := range urls {
		u, err := url.Parse(address)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
			continue
		}
		host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		if domain, err := publicsuffix.EffectiveTLDPlusOne(host); err == nil && !atsDomain(host) {
			domains[domain] = true
		}
	}
	return domains
}

func relevantMail(m decodedMail, companies map[string]bool) bool {
	domain := senderDomain(m.from)
	if domain == "" || forwardingNoise.MatchString(m.subject) {
		return false
	}
	parent, _ := publicsuffix.EffectiveTLDPlusOne(domain)
	return atsDomain(domain) || companies[parent] || recruitingWords.MatchString(m.subject) ||
		recruitingWords.MatchString(m.body)
}

func mailFlags(m decodedMail) []string {
	flags := []string{}
	local, _, _ := strings.Cut(m.from, "@")
	if noReplyName.MatchString(local) {
		flags = append(flags, followup.FlagNoReply)
	}
	if atsDomain(senderDomain(m.from)) {
		flags = append(flags, followup.FlagATS)
	}
	auto, _, _ := strings.Cut(strings.TrimSpace(m.header.Get("Auto-Submitted")), ";")
	auto = strings.TrimSpace(auto)
	if (auto != "" && !strings.EqualFold(auto, "no")) ||
		m.header.Has("X-Autoreply") || m.header.Has("X-Autorespond") ||
		m.header.Has("X-Auto-Reply") || m.header.Has("X-MS-Exchange-Inbox-Rules-Loop") ||
		strings.EqualFold(strings.TrimSpace(m.header.Get("Precedence")), "auto_reply") {
		flags = append(flags, followup.FlagAutoReply)
	}
	return flags
}
