// 量页面实际排版的宽度（12-01，BRW-17）：内置浏览器据此把站点页面等比缩小到刚好放进站点区域。
// 只读尺寸，不改页面。scroll 是整页横向铺开的宽度，view 是当前视口的宽度，都是 CSS 像素。
const root = document.documentElement;
const body = document.body;
return {
    scroll: Math.ceil(Math.max(root.scrollWidth, body ? body.scrollWidth : 0)),
    view: Math.ceil(root.clientWidth || window.innerWidth),
};
