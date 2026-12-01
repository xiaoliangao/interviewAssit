package browser

import (
	"context"
	"errors"
)

type navigationPolicy struct {
	permit func(string) bool
}

// SetNavigationGuard 在此站点的视图安装导航保护；nil 移除保护。
// 回调在界面线程执行，须立即给出结果。
func SetNavigationGuard(p Page, permit func(string) bool) error {
	view, ok := p.(*sitePage)
	if !ok {
		return errors.New("页面不支持导航保护")
	}
	view.setNavigationGuard(permit)
	return nil
}

func (p *sitePage) setNavigationGuard(permit func(string) bool) {
	if permit == nil {
		p.navigation.Store(nil)
		return
	}
	p.navigation.Store(&navigationPolicy{permit: permit})
}

func (p *sitePage) permitsNavigation(address string) bool {
	policy := p.navigation.Load()
	return policy == nil || policy.permit(address)
}

// AfterSiteNavigation 报告已提交的顶层导航。界面回调须把耗时处理交给后台。
func AfterSiteNavigation(p Page, listener func(string)) (func(), error) {
	view, ok := p.(*sitePage)
	if !ok {
		return nil, errors.New("页面不支持导航通知")
	}
	return view.page.OnDidNavigate(listener), nil
}

// OpenHiddenGuarded 在首次加载和重定向前安装导航保护。
func (s Sessions) OpenHiddenGuarded(ctx context.Context, kind SessionKind, address string, testMode bool, permit func(string) bool) (Page, func(), error) {
	return s.openHidden(ctx, kind, address, testMode, permit)
}
