import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostBrowserBridge,
  PORTAL_DETAIL_JS,
  citiesInText,
  PortalPageUnreadable,
  ingestPosting,
  openDb,
  parsePortalDetail,
  portalPageOf,
  saveSource,
  ucWeb,
  type Db,
} from '@assit/core';
import { Posting } from '@assit/contract';
import { stubPage } from './dom-stub.js';
import { fakeWebHost } from './web-fakes.js';

/**
 * 在内置浏览器里看着的官网岗位详情页 → 收进岗位池。
 *
 * 认哪一页按地址里的岗位 id，不按页面像不像；id 和接口采集一致，手收的和订阅采到的是同一条挂牌。
 * 正文按小标题取，认不出就报错 —— 不拿整页正文（含「相关职位」）凑一份 JD。
 */

const BD_URL = 'https://jobs.bytedance.com/campus/position/7667878785178552629/detail';
const QQ_URL = 'https://join.qq.com/post_detail.html?postid=1200791473415778304';
// 内置公司表里没有的租户（智谱那种已登记的会直接认出来，见下面那条）
const FS_URL = 'https://acme-demo.jobs.feishu.cn/campus/position/7590000000000000001/detail';
const FS_KNOWN_URL = 'https://zhipu-ai.jobs.feishu.cn/index/position/7590000000000000002/detail';

/** 照字节详情页的结构拼：h1 + 下面一行元信息 + 「职位描述 / 职位要求」两块，右边一栏「相关职位」 */
const bytedanceHtml = `<html><head><title>XR系统应用开发工程师 - 移动 OS - 字节跳动</title></head><body>
  <div class="header"><h1>校招</h1><div class="nav"><a>首页</a><a>职位</a><a>招聘动态</a></div></div>
  <div class="main">
    <h2 class="job-title">XR系统应用开发工程师 – 移动OS</h2>
    <div class="meta"><span>北京</span> | <span>正式</span> | <span>研发 - 客户端</span> | <span>2027届校园招聘</span></div>
    <div class="block"><div class="block-title">职位描述</div><div class="block-content">负责 XR 系统应用的设计与开发；参与 Android XR 应用的架构设计。</div></div>
    <div class="block"><div class="block-title">职位要求</div><div class="block-content">2027届本科及以上；熟悉 C/C++ 或 Java；有扎实的数据结构基础。</div><button>投递</button></div>
  </div>
  <div class="side"><div class="side-title">相关职位</div><div>客户端开发实习生-Flow 北京 研发</div></div>
</body></html>`;

/** 照腾讯校招详情页拼：标题包在两层里（<div class="title"><span>…</span></div>） */
const tencentHtml = `<html><head><title>岗位详情 | 腾讯校招</title></head><body>
  <div class="banner"><h1>后台开发</h1><div class="tags">技术 应届实习</div></div>
  <div class="card">
    <div class="title"><span>岗位描述</span></div>
    <div class="content">负责实现和优化公司的产品功能，以及构建和维护关键服务与基础设施。</div>
    <div class="title"><span>岗位要求</span></div>
    <div class="content">扎实的编程能力，熟练掌握 C/C++/Java/Go 等其中一门开发语言。</div>
  </div>
</body></html>`;

describe('认哪一页：只按地址里的岗位 id', () => {
  it('字节 / 腾讯校招 / 腾讯社招 / 飞书招聘；id 和接口采集同一种写法', () => {
    expect(portalPageOf(`${BD_URL}?spread=x`)).toMatchObject({
      platform: 'bytedance', platformJobId: '7667878785178552629', company: '字节跳动', url: BD_URL,
    });
    expect(portalPageOf(QQ_URL)).toMatchObject({ platform: 'tencent', platformJobId: '1200791473415778304', company: '腾讯', url: QQ_URL });
    expect(portalPageOf('https://careers.tencent.com/jobdesc.html?postId=123&a=1')).toMatchObject({
      platform: 'tencent', platformJobId: '123', url: 'https://careers.tencent.com/jobdesc.html?postId=123',
    });
    expect(portalPageOf(FS_URL)).toMatchObject({
      platform: 'feishu', platformJobId: 'acme-demo:7590000000000000001', company: null, tenant: 'acme-demo', url: FS_URL,
    });
  });

  it('列表页、首页、别的站都不认', () => {
    for (const u of [
      'https://jobs.bytedance.com/campus/position', 'https://jobs.bytedance.com/', 'https://join.qq.com/post.html',
      'https://zhipu-ai.jobs.feishu.cn/index/position', 'https://www.zhipin.com/job_detail/abc.html', 'not a url',
    ]) expect(portalPageOf(u)).toBeNull();
  });
});

describe('读页面：按小标题取正文', () => {
  it('字节：职位名不取站标 h1（取和页面标题对得上的那个元素）；两块都在、按钮字和「相关职位」不混进来；城市取职位名下面那一行', () => {
    const raw = stubPage(bytedanceHtml, BD_URL).run(PORTAL_DETAIL_JS);
    const p = parsePortalDetail(raw, portalPageOf(BD_URL)!, '字节跳动');
    expect(p.title).toBe('XR系统应用开发工程师 – 移动OS');
    expect(p.jd_text).toContain('职位描述\n负责 XR 系统应用');
    expect(p.jd_text).toContain('职位要求\n2027届本科及以上');
    expect(p.jd_text).not.toContain('相关职位');
    expect(p.jd_text).not.toContain('客户端开发实习生');
    expect(p.jd_text.endsWith('有扎实的数据结构基础。')).toBe(true);
    expect(p.city).toBe('北京');
    expect(p.attrs['hire_type']).toMatchObject({ value: '校招', confidence: 'explicit_jd' });
    expect(p).toMatchObject({ platform: 'bytedance', platform_job_id: '7667878785178552629', company_name: '字节跳动', apply_channel: 'form' });
  });

  it('腾讯：标题包了几层也认得；「应届实习」是实习', () => {
    const raw = stubPage(tencentHtml, QQ_URL).run(PORTAL_DETAIL_JS);
    const p = parsePortalDetail(raw, portalPageOf(QQ_URL)!, '腾讯');
    expect(p.title).toBe('后台开发');
    expect(p.jd_text).toContain('岗位描述\n负责实现和优化');
    expect(p.jd_text).toContain('岗位要求\n扎实的编程能力');
    // 一块读到下一个小标题就停：「岗位要求」那段不会再跟在「岗位描述」后面出现一次
    expect(p.jd_text.match(/扎实的编程能力/g)).toHaveLength(1);
    expect(p.attrs['hire_type']).toMatchObject({ value: '实习' });
  });

  it('页面标题还没换过来（单页应用后补标题）：职位名退到站标「校招」时报错，不收一条叫「校招」的岗位', () => {
    // 2026-10-04 真出过：字节详情页正文先画出来、页面标题还是通用的，读成了 h1 里的站标，收进池子打了 25 分
    const early = bytedanceHtml.replace('<title>XR系统应用开发工程师 - 移动 OS - 字节跳动</title>', '<title>字节跳动校园招聘</title>')
      .replace('<h2 class="job-title">XR系统应用开发工程师 – 移动OS</h2>', '');
    const raw = stubPage(early, BD_URL).run(PORTAL_DETAIL_JS) as { h1: string; titleBy: string };
    expect(raw).toMatchObject({ h1: '校招', titleBy: 'h1' });
    expect(() => parsePortalDetail(raw, portalPageOf(BD_URL)!, '字节跳动')).toThrow(/职位名/);
    expect(stubPage(bytedanceHtml, BD_URL).run(PORTAL_DETAIL_JS)).toMatchObject({ titleBy: 'page-title' });
  });

  it('认不出小标题：报错，不拿整页正文凑', () => {
    const raw = stubPage('<html><body><h1>后端</h1><div>一大段没有小标题的正文，还有相关职位和热门岗位。</div></body></html>', BD_URL)
      .run(PORTAL_DETAIL_JS);
    expect(() => parsePortalDetail(raw, portalPageOf(BD_URL)!, '字节跳动')).toThrow(PortalPageUnreadable);
  });

  it('正文里写着「职位描述如下」的句子不算小标题', () => {
    const raw = stubPage('<html><body><h1>后端</h1><p>职位描述如下</p><p>负责后台服务的设计与开发，参与高并发系统的架构优化，和产品一起把需求落地。</p></body></html>', BD_URL)
      .run(PORTAL_DETAIL_JS);
    expect(() => parsePortalDetail(raw, portalPageOf(BD_URL)!, '字节跳动')).toThrow(PortalPageUnreadable);
  });
});

describe('收进岗位池（web:context / web:ingest-current）', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-portal-page-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function on(html: string, url: string) {
    const f = fakeWebHost(() => html);
    const bridge = new HostBrowserBridge(f.host);
    const tab = await bridge.open(url);
    return { bridge, tabId: tab.tabId };
  }

  it('池里没有：说得出是哪个站哪个岗位（侧栏好给「收进岗位池」）；收完认得出池里那条', async () => {
    expect(ucWeb.context(db, BD_URL)).toMatchObject({ site: 'bytedance', siteLabel: '字节跳动招聘', platformJobId: '7667878785178552629', job: null });
    const { bridge, tabId } = await on(bytedanceHtml, BD_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r).toMatchObject({ company: '字节跳动', title: 'XR系统应用开发工程师 – 移动OS', outcome: 'new_job' });
    expect(ucWeb.context(db, BD_URL).job).toMatchObject({ jobId: r.jobId, postingId: r.postingId, hasFullJd: true });
  });

  it('手收的和订阅采到的是同一条挂牌', async () => {
    const api = ingestPosting(db, Posting.parse({
      platform: 'bytedance', platform_job_id: '7667878785178552629', url: BD_URL, company_name: '字节跳动',
      title: 'XR系统应用开发工程师 – 移动OS', city: '北京', jd_text: '职位描述\n负责 XR 系统应用的设计与开发', apply_channel: 'form',
      collected_by: 'bytedance@1', collected_at: new Date().toISOString(),
    }));
    const { bridge, tabId } = await on(bytedanceHtml, BD_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r.postingId).toBe(api.postingId);
    expect((db.prepare("SELECT COUNT(*) n FROM postings WHERE platform = 'bytedance'").get() as { n: number }).n).toBe(1);
  });

  it('飞书招聘：不知道公司名就不收（说去订阅）；订阅里有这家就用它的名字', async () => {
    const html = bytedanceHtml.replace('字节跳动', '智谱');
    const { bridge, tabId } = await on(html, FS_URL);
    await expect(ucWeb.ingestCurrent(db, bridge, tabId)).rejects.toThrow(/尚未识别该飞书招聘官网对应的公司/);
    expect((db.prepare('SELECT COUNT(*) n FROM jobs').get() as { n: number }).n).toBe(0);

    fs.mkdirSync(path.join(dir, 'facts'), { recursive: true });
    saveSource({ id: 'acme', platform: 'feishu', enabled: true, url: 'https://acme-demo.jobs.feishu.cn/index', company: '智谱', browserUa: true },
      path.join(dir, 'facts', 'sources.yaml'));
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r.company).toBe('智谱');
    expect(ucWeb.context(db, FS_URL).job?.postingId).toBe(r.postingId);
  });

  it('飞书招聘：内置公司表里登记过的租户不订阅也认得', async () => {
    const html = bytedanceHtml.replace('字节跳动', '智谱');
    const { bridge, tabId } = await on(html, FS_KNOWN_URL);
    const r = await ucWeb.ingestCurrent(db, bridge, tabId);
    expect(r.company).toBe('智谱');
  });
});

describe('认城市：两个字的城市名不从词中间认', () => {
  it('「稳定安全」里没有「定安」；「深圳总部」「杭州余杭」「位于上海」照认，按出现先后', () => {
    expect(citiesInText('负责稳定安全的服务端开发')).toEqual([]);
    expect(citiesInText('工作地点：深圳总部、北京、上海')).toEqual(['深圳', '北京', '上海']);
    expect(citiesInText('位于杭州余杭区')).toEqual(['杭州']);
    expect(citiesInText('杭州·西湖区 | 稳定安全')).toEqual(['杭州']);
  });
});
