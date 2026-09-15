import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, app, nativeTheme, shell } from 'electron';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * 两件事必须在 import core 之前做完，因为 core 读的是 process.env。
 *
 * 1. 原生模块的 ABI：Node 和 Electron 不同，仓库里放的是 Node 那份，
 *    Electron 那份单独放在 apps/desktop/native/（见 core/db/index.ts 的注释）。
 * 2. 数据目录：core 默认用 cwd/data，而 Electron 的 cwd 不可预期。
 *    显式指到仓库根的 data/，和 CLI 用同一份 —— 否则你会有两个岗位池。
 */
function bootstrapEnv(): void {
  // 从构建产物自己的位置往上推，不用 app.getAppPath()：
  // 后者的返回值取决于怎么启动（electron <file> / electron <dir> / 打包后），
  // 实测拿到的不是 apps/desktop，于是原生模块的路径解析直接落空。
  // here = apps/desktop/out/main，往上两级是包根，四级是仓库根。
  const pkgRoot = path.resolve(here, '../..');
  const repoRoot = path.resolve(here, '../../../..');

  // 打包之后 here 在 app.asar 里面，上面那两个路径没有意义。
  // 资源改从 process.resourcesPath 取，数据落到用户目录 ——
  // 和 core 的 dataDir() 兜底到同一个地方，这样 CLI 和应用看到同一个库。
  if (app.isPackaged) {
    const res = process.resourcesPath;
    if (!process.env.ASSIT_SQLITE_NATIVE_BINDING) {
      process.env.ASSIT_SQLITE_NATIVE_BINDING = path.join(res, 'native', 'better_sqlite3.node');
    }
    if (!process.env.ASSIT_REGISTRY_DIR) {
      process.env.ASSIT_REGISTRY_DIR = path.join(res, 'employer-registry');
    }
    // 数据目录不在这里定死。 交给 core 的 dataDir() 去解析，
    // 它会先看 ~/.assit-interview/config.json 的指针 —— 否则
    // 「用 CLI 采的岗位在应用里看不到」这个问题就没法修。
    return;
  }

  const nativeBinding = path.resolve(pkgRoot, 'native/better_sqlite3.node');
  if (!process.env.ASSIT_SQLITE_NATIVE_BINDING) {
    if (!existsSync(nativeBinding)) {
      // 不拦下来的话，下一步会掉进 better-sqlite3 的
      // 「NODE_MODULE_VERSION 127 vs 130」—— 那句话对不知情的人毫无信息量。
      throw new Error(
        `缺少 Electron ABI 的 better-sqlite3：\n  ${nativeBinding}\n\n` +
          '跑一次 `pnpm desktop:native` 拉下来。\n' +
          '（它是平台相关的二进制，所以不进 git；Node 那份仍在原位供 CLI 和测试用。）',
      );
    }
    process.env.ASSIT_SQLITE_NATIVE_BINDING = nativeBinding;
  }
  if (!process.env.ASSIT_DATA_DIR) {
    process.env.ASSIT_DATA_DIR = path.resolve(repoRoot, 'data');
  }
  // 注册表进 git、随代码走，所以挂在仓库根而不是 data/ 下面。
  // core 默认从 cwd 往上找，而 Electron 的 cwd 同样不可预期 —— 显式指过去。
  if (!process.env.ASSIT_REGISTRY_DIR) {
    process.env.ASSIT_REGISTRY_DIR = path.resolve(repoRoot, 'vendor/employer-registry');
  }
}
bootstrapEnv();

const { registerIpc } = await import('./ipc.js');

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // 窗口底色跟着系统走，否则深色模式下开窗那一瞬间是一整块白
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171c' : '#f4f5f7',
    webPreferences: {
      preload: path.join(here, '../preload/index.mjs'),
      // 渲染进程不碰 Node，所有能力经 preload 白名单暴露。
      // 岗位池里显示的是抓回来的第三方文本，把 Node 开给它没有任何好处。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const paint = (): void => {
    win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#14171c' : '#f4f5f7');
  };
  nativeTheme.on('updated', paint);
  win.on('closed', () => nativeTheme.removeListener('updated', paint));

  // 渲染层出问题时最难查的是「窗口没出来，日志里什么也没有」。
  // 把加载生命周期和渲染进程的报错都引到主进程日志里。
  const log = (m: string): void => {
    console.log(`[window] ${m}`);
    if (process.env.ASSIT_GUI_LOG) {
      appendFileSync(process.env.ASSIT_GUI_LOG, `${m}\n`, 'utf8');
    }
  };
  win.once('ready-to-show', () => {
    win.show();
    log('ready-to-show → 已显示');
  });
  win.webContents.on('did-finish-load', () => {
    log('did-finish-load');
    if (process.argv.includes('--shot')) {
      const dark = process.argv.includes('--dark');
      void win.webContents
        .executeJavaScript(
          `(() => { document.documentElement.setAttribute('data-theme', ${JSON.stringify(dark ? 'dark' : 'light')}); return true; })()`,
        )
        .then(() => shots(win, dark));
      return;
    }
    // --ui-check：把渲染后的正文读回来再退出。
    // 「没有报错」不等于「渲染出了内容」—— 一个空的 React 树同样安安静静。
    if (process.argv.includes('--ui-check')) {
      // 走一遍真实交互：读今日 → 点进岗位池 → 打开第一行的详情抽屉。
      // 每一步都读回正文，确认不是空树。
      const script = `(async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        // 打包成 app 之后界面上不该出现文件系统路径或命令行调用 —— 那是开发者视角。
        // 每切一页抽查一次，防止它们悄悄回来。
        // （这段是写在模板字符串里的 JS，不能出现反引号。）
        const leaks = new Set();
        const sniff = () => {
          // .path 里是你自己仓库的位置 —— 那是用户数据，不是开发者视角的泄漏。
          // 看不到是哪个 checkout，你就分不清接进来的是哪一份代码。
          const clone = document.body.cloneNode(true);
          clone.querySelectorAll('.path').forEach((n) => n.remove());
          const t = clone.innerText;
          ['/Users/', 'data/facts', 'assit ', '.yaml', 'sqlite3'].forEach((k) => {
            if (t.includes(k)) leaks.add(k);
          });
        };
        // 找不到就抛。之前是 b && b.click()，于是侧栏标签一改名，
        // 所有导航静默失效，截出来的每一张都是当前这一页 —— 而检查照样"通过"。
        const go = (name) => {
          const b = [...document.querySelectorAll('.nav-item')]
            .find(x => x.querySelector('.nav-label')?.textContent.trim() === name);
          if (!b) throw new Error('侧栏没有这一项：' + name);
          b.click();
        };
        const out = {};
        await sleep(1200);
        out.locale = navigator.language + ' | ' + navigator.languages.join(',') +
          ' | Intl=' + Intl.DateTimeFormat().resolvedOptions().locale;
        const main = () => document.querySelector('main')?.innerText ?? document.body.innerText;
        out.today = main();

        go('岗位');
        await sleep(1500);
        out.jobs = main();
        sniff();
        out.rows = document.querySelectorAll('tbody tr').length;
        out.channels = [...document.querySelectorAll('.chhead h2')].map(h => h.innerText).join(' / ');
        out.companies = document.querySelectorAll('.cohead').length;
        const row = document.querySelector('tbody tr');
        row && row.click();
        await sleep(1200);
        out.drawer = document.querySelector('.drawer')?.innerText ?? '(无岗位，未开抽屉)';
        document.querySelector('.drawer-backdrop')?.click();
        await sleep(300);

        go('设置');
        await sleep(1500);
        out.settings = [...document.querySelectorAll('main .card h2')].map(h => h.innerText).join(' / ');
        // 备份入口必须在界面上走得通：打包后的应用没有命令行，而
        // 「我的数据还在吗」恰恰最不该只能在终端里回答（plan S0.1）
        const dataFold = document.querySelector('main #set-data .fold-head');
        if (!dataFold) throw new Error('设置里没有「数据」这一块');
        if (!document.querySelector('main #set-data.open')) dataFold.click();
        await sleep(300);
        const dataText = document.querySelector('main #set-data').innerText;
        // 排掉折叠头自己那个按钮：它的 innerText 带换行，会把日志撑成三行
        out.backupButtons = [...document.querySelectorAll('main #set-data .fold-body button')]
          .map(b => b.innerText.trim());
        // 凭据不跟着备份走这件事要写在按钮旁边，不是等恢复完才说
        out.backupSaysKeychain = dataText.includes('钥匙串');
        sniff();

        go('简历');
        await sleep(1200);
        out.facts = [...document.querySelectorAll('main .card h2')].map(h => h.innerText).join(' / ');
        out.factsInputs = document.querySelectorAll('main input, main select').length;
        out.factsStars = document.querySelectorAll('main .req').length;
        // 技术栈要是可勾的 —— 手打的「Golang」和 JD 解析认的 go 对不上，而且不报错
        out.stackPicks = document.querySelectorAll('main .pick').length;
        // 而且它不是必填：这个工具要能给非技术岗位用
        const stackCell = [...document.querySelectorAll('main .flabel')]
          .find(td => td.textContent.includes('我的技术栈'));
        out.stackRequired = stackCell ? Boolean(stackCell.querySelector('.req')) : null;
        // 代码仓库卡片：整条代码证据链路的入口
        out.reposCard = Boolean([...document.querySelectorAll('main .card h2')]
          .find(h => h.innerText.trim() === '代码仓库'));
        // 主张工作台：能确认、能改措辞，但不能改责任等级
        out.claimsCard = Boolean([...document.querySelectorAll('main .card h2')]
          .find(h => h.innerText.trim() === '主张账本'));
        // 用 textContent 不用 innerText：折叠收起来时 hidden 元素不进 innerText，
        // 而折叠状态存在 localStorage 里、跨运行保留 —— 于是这个闸门会时红时绿，
        // 红的原因还和它要验的东西毫无关系。
        // 「收起来仍然在 DOM 里」另有 hiddenKeepsDom 那一条在管。
        out.claimsReadOnlyLevel = document.body.textContent.includes('责任等级在这里只读');

        // 折叠：默认只展开「基本信息」，其余收起。
        out.folds = [...document.querySelectorAll('main .fold')].length;
        out.foldsOpen = [...document.querySelectorAll('main .fold.open')].length;
        // 收起来的块，内容必须还在 DOM 里。用条件渲染的话子树会被卸载，
        // 于是「收起再展开，我刚填的没了」—— 一个很难让人相信是折叠导致的 bug。
        const shut = [...document.querySelectorAll('main .fold:not(.open) .fold-body')];
        out.hiddenKeepsDom = shut.length > 0 && shut.every(b => b.querySelector('input, select, button, table'));
        // 折叠头收起时是唯一的线索，所以标题和提示都要在
        out.foldHints = [...document.querySelectorAll('main .fold-head')]
          .every(h => h.querySelector('.fold-title') && h.innerText.trim().length > 4);

        // 侧栏那个「N 项必填还没写」要能跳到具体那一项，而不只是切到这一页。
        // 只把人扔到这一页，他还得自己在十几个字段里找是哪一个。
        const todo = document.querySelector('.sidebar-foot .todo');
        if (todo) {
          todo.click();
          await sleep(500);
          // 缺的可能是某个字段，也可能是整段经历 —— 两种都算跳到位
          const jumped = document.querySelector('main .field.jump, main .fold.jump');
          out.jumpField = jumped
            ? (jumped.getAttribute('data-field') ?? jumped.id)
            : '(没跳)';
          out.jumpFocused = Boolean(jumped && jumped.contains(document.activeElement));
        } else {
          out.jumpField = '(必填都填完了，无从验证)';
          out.jumpFocused = null;
        }

        // 职业方向：这个工具默认是给写代码的人用的，但骨架跟职业无关。
        // 当前只实现了计算机，选项要能看见 —— 藏起来假装没这回事，
        // 会让别的职业的人填了半天才发现全是技术岗。
        const intent = [...document.querySelectorAll('main .fold-head')]
          .find(h => h.innerText.includes('求职意向'));
        intent && intent.click();
        await sleep(300);
        const domCell = [...document.querySelectorAll('main .flabel')]
          .find(td => td.textContent.includes('职业方向'));
        out.domainPicker = domCell
          ? [...domCell.closest('tr').querySelectorAll('.pick')].map(b => b.innerText).join(' / ')
          : '(缺)';

        // 表单每一行都必须填满网格。
        //
        // 之前是这样坏的：网格给了列，但输入框各自按内容缩宽（姓名限死 10 字符、
        // 下拉按文字撑），于是一屏上出现六种右边缘 —— 只有左边缘对齐，
        // 网格的钱花了，那条能往下扫的竖线没拿到。
        // 按 offsetTop 分行，量每行最后一个控件的右边缘，全部对齐才算过。
        //
        // 先把这一块展开：收起来时 .field 的 rect 全是 0，量出来「一行、
        // 右边缘 0」，闸门绿得毫无意义 —— 折叠状态还存在 localStorage 里跨运行
        // 保留，所以这不是偶发，是必然。
        const basicFold = document.getElementById('facts-basic');
        if (basicFold && basicFold.querySelector('.fold-body')?.hidden) {
          basicFold.querySelector('.fold-head').click();
          await sleep(500);
        }
        const grid = document.querySelector('.fieldgrid');
        if (grid) {
          const gRight = grid.getBoundingClientRect().right;
          const rows = new Map();
          // 量的是**控件**的右边缘，不是格子的。格子永远填满它那一列，
          // 所以按格子量出来的结论恒为真 —— 第一版就是这么写的，
          // 把姓名框限回 10 字符再跑一遍，闸门照样是绿的。
          for (const f of grid.querySelectorAll('.field')) {
            const ctl = f.querySelector('.row') ?? f.querySelector('input, select, textarea');
            if (!ctl) continue;
            const r = ctl.getBoundingClientRect();
            const key = Math.round(f.getBoundingClientRect().top);
            rows.set(key, Math.max(rows.get(key) ?? 0, Math.round(r.right)));
          }
          const edges = [...rows.values()];
          out.formRows = edges.length;
          // 2px 容差：亚像素布局
          out.formFlush = edges.every(x => Math.abs(x - Math.round(gRight)) <= 2);
          out.formEdges = edges.join(',');
        }
        sniff();

        go('投递');
        await sleep(1200);
        out.apply = [...document.querySelectorAll('main .card h2')].map(h => h.innerText).join(' / ');

        // 练习页在题库是空的时候也必须有内容 —— 它显示的是大纲对照下缺哪一块。
        // 一个空库就一片空白的「练习」页，等于这一页不存在。
        go('练习');
        await sleep(1500);
        out.practiceConcept = document.querySelectorAll('.topic').length;
        out.practiceFirst = document.querySelector('.topic')?.innerText.slice(0, 80) ?? '';
        // 通道接好了但界面上没有按钮，和没做是一回事 —— 这一条恰好发生过：
        // Markdown 导入的 IPC、preload、core、CLI 全都在，渲染层一次都没调用
        out.importMdBtn = [...document.querySelectorAll('main button')]
          .some(b => b.textContent.trim() === '导入 Markdown');
        const algoTab = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === '算法');
        algoTab && algoTab.click();
        await sleep(900);
        out.practiceAlgo = document.querySelectorAll('.topic').length;
        out.practiceAlgoFirst = document.querySelector('.topic')?.innerText.slice(0, 80) ?? '';
        // 八股和算法必须是两份不同的提纲，不是同一份换个标题
        out.practiceTabsDiffer = out.practiceFirst !== out.practiceAlgoFirst;
        // 学习路线：五条路线、每段有要点 / 链接 / 代码练习
        const trackTab = [...document.querySelectorAll('main button')].find(b => b.textContent.trim().startsWith('学习路线'));
        trackTab && trackTab.click();
        await sleep(1200);
        out.trackCards = document.querySelectorAll('main .card h2').length;
        out.trackText = main().slice(0, 300);
        out.trackLinks = [...document.querySelectorAll('main a')].length;
        out.trackExercises = document.querySelectorAll('main .reccard').length;
        out.designTrackBtn = [...document.querySelectorAll('main button')]
          .some(b => b.textContent.trim() === '从 Markdown 设计一条');
        // 「今天该复习」并进了练习，不再是侧栏上的独立入口 ——
        // 它和其余三栏的区别只有一个：谁决定练什么
        // 模拟面试：出题是确定性的，所以空库也必须出得来一场（开场 + 反问至少两题），
        // 而且每道题都得带上「为什么问你这道」
        const mockTab = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === '模拟面试');
        if (!mockTab) throw new Error('练习页没有「模拟面试」这一栏');
        mockTab.click();
        await sleep(1400);
        out.mockRows = document.querySelectorAll('main .tl-row').length;
        out.mockWhy = [...document.querySelectorAll('main .tl-what .faint')].every(n => n.innerText.trim().length > 0);
        out.mockStart = [...document.querySelectorAll('main button')].some(b => b.textContent.trim() === '开始');
        sniff();

        const dueTab = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === '今天该复习');
        if (!dueTab) throw new Error('练习页没有「今天该复习」这一栏');
        dueTab.click();
        await sleep(1000);
        out.drill = main().slice(0, 300);
        sniff();

        const conceptTab = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === '八股');
        conceptTab && conceptTab.click();
        await sleep(900);

        const addBtn = [...document.querySelectorAll('.topic button')].find(b => b.textContent.trim() === '加题');
        addBtn && addBtn.click();
        await sleep(400);
        out.practiceDrawer = document.querySelector('.drawer h2')?.innerText ?? '';
        document.querySelector('.drawer-backdrop')?.click();
        await sleep(300);
        sniff();

        // 录音并进了面经：数据层早就连着（interview_sessions.recording_id），
        // 以前只有界面把它们劈开
        go('面经');
        await sleep(900);
        const recTab = [...document.querySelectorAll('main .page-head button')].find(b => b.textContent.trim() === '录音');
        if (!recTab) throw new Error('面经页没有「录音」这一栏');
        recTab.click();
        await sleep(1200);
        // 取面板正文，但先把「关联岗位」那个下拉藏起来 —— innerText 按 CSS
        // 算可见文本，而下拉里躺着三十个 <option>，不藏的话日志里就只剩
        // 一屏岗位名，真正要看的那几句被挤出 600 字符之外
        const sels = [...document.querySelectorAll('main select')];
        sels.forEach(el => { el.style.display = 'none'; });
        out.interview = [...document.querySelectorAll('main .card, main .sub')]
          .map(n => n.innerText).join(' ⏐ ').slice(0, 600);
        sels.forEach(el => { el.style.display = ''; });
        sniff();
        // 同意勾选框是这一屏的闸门：没勾上「开始录制」必须是禁用的
        const consent = document.querySelector('.consent input');
        const startBtn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '开始录制');
        out.hasConsent = Boolean(consent);
        out.startDisabledBeforeConsent = startBtn ? startBtn.disabled : null;
        if (consent) {
          consent.click();
          await sleep(200);
          const after = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '开始录制');
          out.startDisabledAfterConsent = after ? after.disabled : null;
        }
        // 界面渲染出来不等于后面那一跳接得上：一个没 import 的符号在主进程里
        // 就是个 ReferenceError，而面板照样画得好好的。挨个真调一遍只读通道。
        out.ipc = {};
        const probes = [
          ['context', () => window.assit.context()],
          ['settings', () => window.assit.settings()],
          ['practiceBoard', () => window.assit.practiceBoard('concept')],
          ['practiceQueue', () => window.assit.practiceQueue({ kind: 'algorithm' })],
          ['drillBoard', () => window.assit.drillBoard()],
          ['facets', () => window.assit.facets()],
          ['applyPipeline', () => window.assit.applyPipeline()],
          ['applyEventTypes', () => window.assit.applyEventTypes()],
          ['queueList', () => window.assit.queueList()],
          ['schedUpcoming', () => window.assit.schedUpcoming(14)],
          ['recList', () => window.assit.recList()],
          ['guardList', () => window.assit.guardList()],
          ['ivSessions', () => window.assit.ivSessions()],
          ['reposList', () => window.assit.reposList()],
        ];
        for (const [name, fn] of probes) {
          try { await fn(); out.ipc[name] = 'ok'; }
          catch (e) { out.ipc[name] = String(e && e.message || e); }
        }
        out.ipcBad = Object.entries(out.ipc).filter(([, v]) => v !== 'ok').map(([k, v]) => k + ': ' + v);

        // 面经是整个系统唯一的闭环，这一屏空了等于闭环断了。
        //
        // 要先切回「逐题复盘」：上面验录音时切过栏，而 go() 只是换面板，
        // 面板内部的 tab 状态是留着的 —— 不切回来这一段会读到录音那一栏，
        // 然后「记一场面试」找不到，闸门红得莫名其妙
        go('面经');
        await sleep(900);
        const turnsTab = [...document.querySelectorAll('main .page-head button')].find(b => b.textContent.trim() === '逐题复盘');
        if (!turnsTab) throw new Error('面经页没有「逐题复盘」这一栏');
        turnsTab.click();
        await sleep(1200);
        out.review = [...document.querySelectorAll('main h1, main .sub, main .empty')]
          .map(h => h.innerText).join(' ⏐ ').slice(0, 400);
        const rec = [...document.querySelectorAll('main button')].find(b => b.textContent.trim() === '记一场面试');
        rec && rec.click();
        await sleep(400);
        out.reviewDrawer = document.querySelector('.drawer h2')?.innerText ?? '';
        // 类型必须能选真实/模拟 —— 它不是标签，它改变后果
        out.reviewKinds = [...document.querySelectorAll('.drawer select option')].map(o => o.innerText).join('/');
        document.querySelector('.drawer-backdrop')?.click();
        await sleep(250);
        sniff();

        out.leaks = [...leaks];
        return JSON.stringify(out);
      })()`;
      setTimeout(() => {
        void win.webContents
          .executeJavaScript(script)
          .then((raw: string) => {
            const r = JSON.parse(raw) as Record<string, string | number>;
            log(`ui-check 语言：${String(r.locale)}`);
            log(`ui-check 今日 ${String(r.today).length} 字符`);
            log(`ui-check 岗位池 ${r.rows} 行\n${String(r.jobs).slice(0, 700)}`);
            log(`ui-check 详情抽屉：\n${String(r.drawer).slice(0, 600)}`);
            log(`ui-check 岗位池分组：${String(r.channels)} · ${r.companies} 家公司`);
            log(`ui-check 设置：${String(r.settings)}`);
            log(`ui-check 事实库：${String(r.facts)}`);
            log(`ui-check 事实库可编辑控件 ${r.factsInputs} 个 · 必填星标 ${r.factsStars} 个`);
            log(
              `ui-check 折叠 ${r.folds} 块（展开 ${r.foldsOpen}）· 收起仍在 DOM=${r.hiddenKeepsDom} · 头部信息完整=${r.foldHints}`,
            );
            log(
              `ui-check 备份入口：${(r.backupButtons as unknown as string[]).join(' / ')}` +
                ` · 说明凭据不跟着走=${r.backupSaysKeychain}`,
            );
            log(`ui-check 职业方向：${String(r.domainPicker)}`);
            log(
              `ui-check 基本信息表单：${r.formRows} 行 · 每行都填满网格=${r.formFlush}` +
                ` （各行右边缘 ${String(r.formEdges)}）`,
            );
            log(`ui-check 必填跳转：${String(r.jumpField)} · 已聚焦=${r.jumpFocused}`);
            log(
              `ui-check 技术栈可勾选 ${r.stackPicks} 项 · 必填=${r.stackRequired} ` +
                `· 代码仓库卡片=${r.reposCard} · 主张工作台=${r.claimsCard}` +
                `（责任等级只读=${r.claimsReadOnlyLevel}）`,
            );
            log(`ui-check 路径/命令行泄漏：${(r.leaks as unknown as string[]).join('、') || '无'}`);
            log(`ui-check 投递管线：${String(r.apply)}`);
            log(`ui-check 题库：${String(r.drill)}`);
            log(
              `ui-check 练习：八股 ${r.practiceConcept} 块 / 算法 ${r.practiceAlgo} 块 ` +
                `· 两份提纲不同=${r.practiceTabsDiffer} · 加题抽屉「${String(r.practiceDrawer)}」`,
            );
            log(
              `ui-check 学习路线：${r.trackCards} 段 · ${r.trackLinks} 条外链 · ` +
                `${r.trackExercises} 条代码练习 · 从 md 设计入口=${r.designTrackBtn}`,
            );
            log(`ui-check Markdown 导题入口=${r.importMdBtn}`);
            log(
              `ui-check 模拟面试：预览 ${r.mockRows} 道 · 每道都写了为什么=${r.mockWhy} ` +
                `· 开始按钮=${r.mockStart}`,
            );
            log(`ui-check 复盘：${String(r.review)}`);
            log(`ui-check 复盘抽屉「${String(r.reviewDrawer)}」类型 ${String(r.reviewKinds)}`);
            log(`ui-check IPC 只读通道：${(r.ipcBad as unknown as string[]).join(' ⏐ ') || '全部正常'}`);
            log(`ui-check 面试录音（main 尾部）：\n${String(r.interview)}`);
            log(
              `ui-check 同意闸门：勾选框=${r.hasConsent} ` +
                `勾选前禁用=${r.startDisabledBeforeConsent} 勾选后禁用=${r.startDisabledAfterConsent}`,
            );
            // 岗位数可以为 0（新库就是 0），但同意闸门必须存在且默认拦住。
            const gateOk =
              Number(r.factsInputs) > 10 &&
              Number(r.factsStars) > 0 &&
              Number(r.stackPicks) > 40 &&
              String(r.stackRequired) === 'false' &&
              Boolean(r.reposCard) &&
              Boolean(r.claimsCard) &&
              Boolean(r.claimsReadOnlyLevel) &&
              // 一屏上六种右边缘的表单，不该再回来
              Boolean(r.formFlush) &&
              // 收起来的话上面那条是空跑。真表单有四行
              Number(r.formRows) >= 4 &&
              Number(r.companies) > 0 &&
              Number(r.practiceConcept) > 5 &&
              Number(r.practiceAlgo) > 5 &&
              // 有通道没入口等于没做
              Boolean(r.importMdBtn) &&
              Boolean(r.designTrackBtn) &&
              // 一道说不出理由的题，和从八股册子里抽的没区别
              Number(r.mockRows) >= 2 &&
              Boolean(r.mockWhy) &&
              Boolean(r.mockStart) &&
              Number(r.trackCards) > 2 &&
              Number(r.trackExercises) > 0 &&
              Number(r.trackLinks) > 2 &&
              Boolean(r.practiceTabsDiffer) &&
              String(r.reviewDrawer) === '记一场面试' &&
              String(r.reviewKinds).includes('真实面试') &&
              // 只认「标题里带着是哪一块」，分隔符怎么写是文案的事
              /^加一道题[：:]\s*\S/.test(String(r.practiceDrawer)) &&
              (r.ipcBad as unknown as string[]).length === 0 &&
              (r.leaks as unknown as string[]).length === 0 &&
              (r.backupButtons as unknown as string[]).some((b) => b.startsWith('备份到')) &&
              (r.backupButtons as unknown as string[]).some((b) => b.includes('从备份恢复')) &&
              Boolean(r.backupSaysKeychain) &&
              Boolean(r.hasConsent) &&
              Boolean(r.startDisabledBeforeConsent) &&
              !r.startDisabledAfterConsent;
            app.exit(gateOk ? 0 : 1);
          })
          .catch((e: Error) => {
            log(`ui-check 失败：${e.message}`);
            app.exit(1);
          });
      }, 800);
    }
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) =>
    log(`did-fail-load ${code} ${desc} ${url}`),
  );
  win.webContents.on('preload-error', (_e, file, err) => log(`preload-error ${file}: ${err.message}`));
  win.webContents.on('render-process-gone', (_e, d) => log(`render-process-gone ${d.reason}`));
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) log(`renderer console: ${message}`);
  });

  // 外链一律交给系统浏览器：岗位详情里的 URL 来自第三方，
  // 不能让它在应用窗口里导航。
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const devServer = process.env.ELECTRON_RENDERER_URL;
    if (devServer && url.startsWith(devServer)) return;
    e.preventDefault();
    void shell.openExternal(url);
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(here, '../renderer/index.html'));
  }
  return win;
}

/**
 * `--smoke`：不开窗口，把主进程真正会走的那条链路跑一遍然后退出。
 *
 * 存在的理由是原生模块：better-sqlite3 的 .node 按 ABI 编译，
 * Electron 和 Node 用的不是同一份。这件事只有在 Electron 里真开一次库
 * 才能验出来 —— 单测和 CLI 全绿也说明不了桌面壳能跑。
 */
async function smoke(): Promise<void> {
  // macOS 上 Electron 是个 .app bundle，stdout 不一定回到调用方的终端。
  // 结果同时写文件，CI 和人工核验都读文件。
  const reportFile = process.env.ASSIT_SMOKE_OUT;
  const report = (text: string, code: number): void => {
    console.log(text);
    if (reportFile) writeFileSync(reportFile, text, 'utf8');
    app.exit(code);
  };
  const out: string[] = [];
  try {
    const core = await import('@assit/core');
    out.push(`data dir       ${core.paths.data}`);
    out.push(`native binding ${process.env.ASSIT_SQLITE_NATIVE_BINDING ?? '(默认 Node ABI)'}`);
    const db = core.openDb();
    const n = db.prepare('SELECT COUNT(*) n FROM jobs').get() as { n: number };
    out.push(`sqlite         ok，岗位 ${n.n} 个`);
    const v = {
      profileVersion: core.currentProfileVersion(),
      rubricVersion: (() => {
        try {
          return core.loadRubric().version;
        } catch {
          return '(未配置)';
        }
      })(),
    };
    out.push(`versions       profile=${v.profileVersion} rubric=${v.rubricVersion}`);
    const rows = core.queryJobs(db, v, { limit: 3 });
    out.push(`queryJobs      返回 ${rows.length} 行`);
    rows.forEach((r) => out.push(`               ${r.finalScore ?? '—'}  ${r.company} · ${r.title}`));
    const t = core.todaySummary(db, v);
    out.push(`todaySummary   新增 ${t.newToday}，未打分 ${t.unscored}，异常源 ${t.brokenSources.length}`);
    db.close();
    report(`SMOKE OK\n${out.map((l) => `  ${l}`).join('\n')}`, 0);
  } catch (e) {
    report(`SMOKE FAIL\n${out.map((l) => `  ${l}`).join('\n')}\n  ${(e as Error).stack}`, 1);
  }
}

/**
 * `--shot [浅|深]`：把每个面板截一张图存到 out/shots/。
 *
 * 视觉这件事读 CSS 是看不出来的 —— 对比度够不够、一屏挤不挤、
 * 哪块文字在深色下糊了，只有看图才知道。截图当验收物，和 --ui-check
 * 读正文是两件互补的事：一个验「有没有」，一个验「好不好看清」。
 */
async function shots(win: BrowserWindow, dark: boolean): Promise<void> {
  const fsp = await import('node:fs');
  const pathp = await import('node:path');
  const dir = pathp.join(process.env.ASSIT_DATA_DIR ?? '.', 'out', 'shots');
  fsp.mkdirSync(dir, { recursive: true });
  // 和侧栏保持一致。改过侧栏却没改这里的后果是 --shot 直接抛错，
  // 而它不在 pnpm check 里，所以会一直坏到下次有人想看看界面长什么样
  const panels = ['今日', '岗位', '投递', '简历', '练习', '面经', '设置'];
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  await wait(1500);
  for (const name of panels) {
    // 同 --ui-check：按标签精确匹配并在找不到时抛错。
    // 匹配不上却静默继续，会截出一叠内容相同、文件名不同的图。
    await win.webContents.executeJavaScript(
      `(() => { const b = [...document.querySelectorAll('.nav-item')]
          .find(x => x.querySelector('.nav-label')?.textContent.trim() === ${JSON.stringify(name)});
        if (!b) throw new Error('侧栏没有这一项：' + ${JSON.stringify(name)});
        b.click(); return true; })()`,
    );
    await wait(900);
    const img = await win.webContents.capturePage();
    const file = pathp.join(dir, `${dark ? 'dark' : 'light'}-${name}.png`);
    fsp.writeFileSync(file, img.toPNG());
    console.log(`[shot] ${file}`);
  }

  // 折叠块里的内容截不到 —— 而表单几乎都在折叠块里。
  // 逐块展开、只留这一块，单独截一张：一屏一件事，才看得出排版好不好。
  const folds: [string, string][] = [
    ['简历', 'facts-basic'],
    ['简历', 'facts-edu'],
    ['简历', 'facts-intent'],
    ['设置', 'set-mail'],
  ];
  for (const [panel, foldId] of folds) {
    await win.webContents.executeJavaScript(
      `(async () => {
        const b = [...document.querySelectorAll('.nav-item')]
          .find(x => x.querySelector('.nav-label')?.textContent.trim() === ${JSON.stringify(panel)});
        if (!b) throw new Error('侧栏没有这一项：' + ${JSON.stringify(panel)});
        b.click();
        await new Promise(r => setTimeout(r, 600));
        // 全收起来，只留要看的那一块
        for (const f of document.querySelectorAll('.fold')) {
          const head = f.querySelector('.fold-head');
          const body = f.querySelector('.fold-body');
          const want = f.id === ${JSON.stringify(foldId)};
          if (body && head && body.hidden === want) head.click();
        }
        await new Promise(r => setTimeout(r, 400));
        window.scrollTo(0, 0);
        return true;
      })()`,
    );
    await wait(700);
    const img2 = await win.webContents.capturePage();
    const f2 = pathp.join(dir, `${dark ? 'dark' : 'light'}-fold-${foldId}.png`);
    fsp.writeFileSync(f2, img2.toPNG());
    console.log(`[shot] ${f2}`);
  }
  // 面板里的二级栏也要能截到 —— 模拟面试、今天该复习这些都藏在 tab 后面，
  // 而它们恰恰是新写的那几屏
  const tabs: [string, string][] = [
    ['练习', '模拟面试'],
    ['练习', '学习路线'],
  ];
  for (const [panel, tab] of tabs) {
    await win.webContents.executeJavaScript(
      `(async () => {
        const b = [...document.querySelectorAll('.nav-item')]
          .find(x => x.querySelector('.nav-label')?.textContent.trim() === ${JSON.stringify(panel)});
        if (!b) throw new Error('侧栏没有这一项：' + ${JSON.stringify(panel)});
        b.click();
        await new Promise(r => setTimeout(r, 700));
        const t = [...document.querySelectorAll('main button')]
          .find(x => x.textContent.trim() === ${JSON.stringify(tab)});
        if (!t) throw new Error('这一页没有这一栏：' + ${JSON.stringify(tab)});
        t.click();
        return true;
      })()`,
    );
    await wait(1200);
    const img3 = await win.webContents.capturePage();
    const f3 = pathp.join(dir, `${dark ? 'dark' : 'light'}-tab-${tab}.png`);
    fsp.writeFileSync(f3, img3.toPNG());
    console.log(`[shot] ${f3}`);
  }

  // 抽屉里的内容也要截到 —— 投递的时间线、排期、授权凭据全在抽屉里，
  // 而那是这一屏真正的内容。库里没有投递记录时跳过，不报错。
  await win.webContents.executeJavaScript(
    `(async () => {
      const b = [...document.querySelectorAll('.nav-item')]
        .find(x => x.querySelector('.nav-label')?.textContent.trim() === '投递');
      if (!b) throw new Error('侧栏没有「投递」');
      b.click();
      await new Promise(r => setTimeout(r, 900));
      const rows = [...document.querySelectorAll('main .card tbody tr')]
        .filter(tr => tr.querySelector('.score'));
      const target = rows[rows.length - 1];
      if (target) target.click();
      return Boolean(target);
    })()`,
  ).then(async (opened: unknown) => {
    if (!opened) {
      console.log('[shot] 没有投递记录，跳过抽屉');
      return;
    }
    await wait(1200);
    const img4 = await win.webContents.capturePage();
    const f4 = pathp.join(dir, `${dark ? 'dark' : 'light'}-drawer-投递.png`);
    fsp.writeFileSync(f4, img4.toPNG());
    console.log(`[shot] ${f4}`);
  });

  app.exit(0);
}

/**
 * `--pdf-check`：证明不装 Chrome 也能出 PDF。
 *
 * 这是 plan-v2 A2 的验收条件，而它没法靠 --ui-check 顺带验到：
 * 那条路要先有一份填好的事实库。这里直接把渲染这一环单拎出来跑 ——
 * 用 Electron 自带的 Chromium 打印一页，检查落盘的确实是个 PDF。
 */
async function pdfCheck(): Promise<void> {
  const { printToPdf } = await import('./pdf.js');
  const os2 = await import('node:os');
  const fsp = await import('node:fs');
  const pathp = await import('node:path');
  const out = pathp.join(fsp.mkdtempSync(pathp.join(os2.tmpdir(), 'assit-pdfcheck-')), 'x.pdf');
  const r = await printToPdf('<h1>简历渲染自检</h1><p>不依赖系统 Chrome。</p>', out);
  const head = r.ok && fsp.existsSync(out) ? fsp.readFileSync(out).subarray(0, 5).toString('latin1') : '';
  const bytes = r.ok && fsp.existsSync(out) ? fsp.statSync(out).size : 0;
  console.log(`[pdf-check] ok=${r.ok} 魔数=${head} 字节=${bytes} ${r.reason ?? ''}`);
  app.exit(r.ok && head === '%PDF-' && bytes > 500 ? 0 : 1);
}

/**
 * 界面语言钉成简体中文。
 *
 * 它管得住 `navigator.language` 和 `toLocaleString`，但**管不住原生日期控件
 * 的格式** —— `<input type="datetime-local">` 跟的是操作系统区域，不是这个
 * 开关。这台机器的区域是 zh_SG，于是日期渲染成 `15/09/2026`（日/月/年）。
 *
 * 系统设置不该由这个应用去改，所以那一半在界面上解决：选完之后旁边用
 * 中文把选中的时间回显一遍（见 Apply.tsx 的 WhenInput）。`09/10` 到底是
 * 9 月 10 号还是 10 月 9 号，不能靠猜 —— 那是排面试时间的输入框。
 */
app.commandLine.appendSwitch('lang', 'zh-CN');

void app.whenReady().then(() => {
  if (process.argv.includes('--pdf-check')) {
    void pdfCheck();
    return;
  }
  if (process.argv.includes('--smoke')) {
    void smoke();
    return;
  }
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
