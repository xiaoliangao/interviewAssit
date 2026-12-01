// 岗位可能放在独立滚动区，也可能随整页滚动。
let area = null;
for (const selector of args.selectors ?? []) {
    area = Array.from(document.querySelectorAll(selector)).find(node => {
        const style = getComputedStyle(node);
        return visible(node) && /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2;
    });
    if (area) break;
}
const root = area ?? document.scrollingElement;
const canScroll = !!root && root.scrollHeight - root.clientHeight - root.scrollTop > 2;
if (canScroll && args.move) {
    root.scrollTop = Math.min(root.scrollHeight, root.scrollTop + Math.max(1, root.clientHeight));
}
return {can_scroll: canScroll};
