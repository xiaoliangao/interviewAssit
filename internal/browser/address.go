package browser

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"

	"golang.org/x/net/idna"
)

var ErrPublicAddress = errors.New("仅允许访问公网 HTTP 或 HTTPS 网页")

var nonPublic = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), // 运营商共享地址
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("64:ff9b::/96"), // 转换和隧道地址可能转发到不可访问的 IPv4
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2001::/32"),
	netip.MustParsePrefix("::/96"),
	netip.MustParsePrefix("::ffff:0:0:0/96"),
}

// fakeIP 是代理软件 fake-ip 模式发给域名的假地址段（12-01 定）。本机开了 TUN 加 fake-ip 时，所有域名都解析到这一段，
// 真实连接由代理按域名去建，App 看不到真实地址。所以只对 https 放行：证书按域名校验，
// 有人把域名指向内网设备时，那台设备拿不出这个域名的证书，握手就断。网址里直接写的 IP 不走这里，仍按 AllowedIP。
var fakeIP = netip.MustParsePrefix("198.18.0.0/15")

// ErrFakeIPPlain：解析到 fake-ip 地址但网址是 http。算作 ErrPublicAddress 的一种，调用方按 ErrPublicAddress 处理。
var ErrFakeIPPlain error = fakeIPPlainError{}

type fakeIPPlainError struct{}

func (fakeIPPlainError) Error() string {
	return "本机代理使用 fake-ip 模式，只能打开 HTTPS 网页"
}
func (fakeIPPlainError) Is(target error) bool { return target == ErrPublicAddress }

// CheckResolvedIP 检查域名解析出来、真正要连的地址。
func CheckResolvedIP(ip netip.Addr, https bool) error {
	if AllowedIP(ip) {
		return nil
	}
	if fakeIP.Contains(ip.Unmap()) {
		if https {
			return nil
		}
		return ErrFakeIPPlain
	}
	return ErrPublicAddress
}

func AllowedIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, prefix := range nonPublic {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

// CheckHostLiteral 先核对网址本身；假地址段的代理例外只适用于域名解析的结果。
func CheckHostLiteral(host string, testLocal bool) error {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	ip, err := netip.ParseAddr(host)
	if err != nil {
		host, err = idna.Lookup.ToASCII(host)
		if err != nil {
			return ErrPublicAddress
		}
		host = strings.TrimSuffix(host, ".")
		ip, _ = netip.ParseAddr(host)
	}
	if testLocal && (host == "127.0.0.1" || host == "localhost") {
		return nil
	}
	if ip.IsValid() {
		if ip.Zone() != "" || !AllowedIP(ip) {
			return ErrPublicAddress
		}
		return nil
	}
	if host == "" || host == "localhost" || host == "local" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return ErrPublicAddress
	}
	// 浏览器会把以数字结尾的域名按 IPv4 解析；只接受上面已检查的标准写法。
	last := host[strings.LastIndexByte(host, '.')+1:]
	if _, err := strconv.ParseUint(last, 0, 32); err == nil || strings.Trim(last, "0123456789") == "" {
		return ErrPublicAddress
	}
	return nil
}

// CheckBrowserHost 在加载页面前检查 DNS 返回的每一个地址，调用方可用 ctx 限制解析时间。
func CheckBrowserHost(ctx context.Context, u *url.URL, testMode bool) error {
	if u == nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Opaque != "" {
		return ErrPublicAddress
	}
	host := u.Hostname()
	if err := CheckHostLiteral(host, testMode); err != nil {
		return err
	}
	if testMode && (host == "127.0.0.1" || strings.EqualFold(host, "localhost")) {
		return nil
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return nil
	}
	host, err := idna.Lookup.ToASCII(host)
	if err != nil {
		return ErrPublicAddress
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return fmt.Errorf("无法解析网页地址：%w", err)
	}
	if len(addresses) == 0 {
		return ErrPublicAddress
	}
	for _, ip := range addresses {
		if err := CheckResolvedIP(ip, u.Scheme == "https"); err != nil {
			return err
		}
	}
	return nil
}
