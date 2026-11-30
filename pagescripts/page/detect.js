const body = document.body;
const noBlock = {kind: "", detail: ""};
if (!body) return noBlock;
const shown = selector => Array.from(body.querySelectorAll(selector)).filter(visible);
const signal = (kind, detail) => ({kind, detail});
const words = (root, limit = 60000) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let result = "";
    for (let child; result.length < limit && (child = walker.nextNode());) {
        const parent = child.parentElement;
        if (parent && !parent.closest(fieldValueNodes + ", noscript") && visible(parent)) {
            result += " " + child.nodeValue.slice(0, 1000);
        }
    }
    return trim(result);
};

const slider = /(?:请\s*)?拖动\s*(?:下方)?\s*滑块|滑块验证|slide to verify|drag the slider/i;
const captcha = /(?:图形|图片|图像)验证码|请输入图中的验证码|image captcha|enter the characters (?:shown|above)/i;
const sms = /短信验证码|手机验证码|短信验证|SMS (?:code|verification)|(?:send|text)(?: a)? (?:verification|security) code/i;
const sendCode = /获取验证码|发送验证码|重新发送验证码|Get (?:the )?code|Send (?:the )?code/i;
const login = /登录|登入|安全验证|身份验证|手机验证|注册|sign in|log in|security verification|verify your identity/i;
const heading = "h1,h2,h3,[role=heading]";
const quota = /(?:今日\s*)?(?:(?:仅|只)\s*)?(?:还剩|仅剩|剩余)\s*[0-9０-９]{1,5}\s*次|(?:今日|今天)(?:的)?(?:沟通人数|沟通次数|打招呼次数|投递次数|申请次数)?\s*(?:已达(?:到)?上限|已用完)|(?:daily (?:contact|application) limit reached)|[0-9]{1,5} (?:attempts|applications|contacts) (?:remaining|left)/i;

const visibleFrames = shown("iframe");
const hosts = visibleFrames.map(frame => {
    try { return new URL(frame.src).hostname.toLowerCase(); }
    catch { return ""; }
});
const sliderHosts = /(?:^|\.)(?:geetest\.com|captcha\.qq\.com|turing\.captcha\.qcloud\.com|captcha\.aliyun\.com|captcha-open\.aliyuncs\.com|nocaptcha\.aliyun\.com)$/i;
const pictureHosts = /(?:^|\.)(?:recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com)$/i;
const sliderWidget = "[class*='geetest_slider'], [class*='geetest_btn'], [id^='tcaptcha_'], #tcaptcha, #aliyunCaptcha, [id^='aliyunCaptcha-'], [id^='nc_'][id$='_wrapper'], .nc-container, [class*='yidun_slider']";
const captchaMarker = node => /captcha/i.test([node.id, node.className, node.getAttribute("src"), node.getAttribute("name")].join(" "));
const content = words(body);
const sliderText = content.match(slider)?.[0];
if (sliderText || hosts.some(host => sliderHosts.test(host)) || shown(sliderWidget).length) {
    return signal("slider", sliderText ?? "滑块验证");
}
const captchaText = content.match(captcha)?.[0];
if (captchaText || hosts.some(host => pictureHosts.test(host)) ||
    visibleFrames.some(frame => /\/recaptcha\//i.test(frame.src)) ||
    shown(".g-recaptcha, .h-captcha, .cf-turnstile").length || shown("img, canvas").some(captchaMarker)) {
    return signal("captcha", captchaText ?? "图形验证码");
}

const dialogs = shown("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]");
for (const dialog of dialogs) {
    const text = words(dialog, 10000);
    const title = [dialog.getAttribute("aria-label") ?? "", ...Array.from(dialog.querySelectorAll(heading)).filter(visible).map(node => words(node, 160))].join(" ");
    const clue = text.match(sms)?.[0] ?? title.match(sms)?.[0];
    if (clue || (login.test(title + " " + text) && sendCode.test(text))) {
        return signal("sms", clue ?? text.match(sendCode)[0]);
    }
}
const mainHeadings = shown("h1, main h2, [role=main] [role=heading]").filter(node =>
    !node.closest("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]"));
const primaryHeadings = mainHeadings.filter(node => node.localName === "h1" || node.getAttribute("aria-level") === "1");
const mainTitles = (primaryHeadings.length ? primaryHeadings : mainHeadings).slice(0, 10)
    .map(node => words(node, 160));
const verificationPage = /^(?:请(?:先)?\s*)?(?:(?:手机|账号|账户|安全|短信|密码|邮箱)?\s*(?:登录|登入|注册)(?:验证)?|(?:身份|安全|手机|短信)(?:验证|验证码))(?=$|[\s：:！!。，,.])|^(?:please\s+)?(?:secure\s+)?(?:sign[ -]in|log[ -]in|security verification|verify your identity|sms verification)(?:$|[\s.!:])/i;
if (mainTitles.some(title => verificationPage.test(title))) {
    const clue = content.match(sms)?.[0];
    if (clue || sendCode.test(content) || shown("input[autocomplete=one-time-code]").length) {
        return signal("sms", clue ?? content.match(sendCode)?.[0] ?? "短信验证码");
    }
    if (mainTitles.some(title => /^(?:安全验证|security verification)/i.test(title)) &&
        shown("input").some(captchaMarker)) {
        return signal("captcha", "安全验证");
    }
}
const quotaText = content.match(quota)?.[0];
return quotaText ? signal("quota", quotaText) : noBlock;
