# 用法：python3 gen4.py <deedy|moderncv|hijiangtao|liweitianux|typst> [preview] [long] [long2] [d1|d2]
# 把同一份假数据填进五套来自 awesome-resume-for-chinese 的模板（四套 LaTeX + 一套 Typst）
import sys
key = sys.argv[1]; preview = 'preview' in sys.argv[2:]; long_ = 'long' in sys.argv[2:]; long2 = 'long2' in sys.argv[2:]
density = 2 if 'd2' in sys.argv[2:] else 1 if 'd1' in sys.argv[2:] else 0

def tex(s):  # 所有字段先转义，再整体包一层花括号
    rep = {'\\': r'\textbackslash{}', '&': r'\&', '%': r'\%', '$': r'\$', '#': r'\#', '_': r'\_',
           '{': r'\{', '}': r'\}', '~': r'\textasciitilde{}', '^': r'\textasciicircum{}'}
    return ''.join(rep.get(ch, ch) for ch in s if ch >= ' ')
def link(uri, s): return r'\href{%s}{%s}' % (uri, s) if preview else s
def bullet(bid, text, claims=()):
    segs, rest, n = [], text, 0
    for cid, frag in claims:
        i = rest.index(frag)
        if i: segs.append(link('cv://item/%s/%d' % (bid, n), tex(rest[:i]))); n += 1
        segs.append(link('cv://claim/' + cid, tex(frag))); rest = rest[i + len(frag):]
    if rest: segs.append(link('cv://item/%s/%d' % (bid, n), tex(rest)))
    return ''.join(segs)
def dates(d): return '{' + '~--~'.join(tex(x) for x in d.split(' – ')) + '}'

D = {
 'name': '姓名', 'phone': '138 0000 0000', 'email': 'name@example.com', 'github': 'github.com/username',
 'intent': '后端开发工程师 · 2027 届校招',
 'edu': [('北京邮电大学', '计算机科学与技术', '本科', '2023.09 – 2027.06', '主修课程：数据结构、操作系统、计算机网络、数据库系统')],
 'work': [('美团', '后端开发实习生', '2025.07 – 2025.10', [
      ('E01', '参与订单服务读写分离改造，实现读写路由与主从延迟下的读一致性兜底', ()),
      ('E02', '用 Kafka 做下单削峰，高峰期下单接口不再超时', ()),
      ('E03', '用 JMeter 阶梯压测下单接口，定位库存扣减的行锁竞争，QPS 从 1.2k 提到 4k', (('C01', 'QPS 从 1.2k 提到 4k'),))])],
 'proj': [('校园二手交易平台', 'Go / Gin / MySQL / Redis', '2024.03 – 2024.06', [
      ('E04', '商品搜索与下单服务，Redis 缓存热门商品，服务日活 2000 的校园用户', ()),
      ('E05', '为商品详情接入 Redis 缓存，p99 由 120ms 降至 15ms', ())]),
          ('分布式 KV 存储', '课程设计 · Go / Raft', '2024.09 – 2024.12', [
      ('E06', '实现 Raft 选主与日志复制，三节点下任意宕一台不丢已提交的写', ())])],
 'award': [('ACM-ICPC 区域赛', '铜牌', '2023.11')],
 'skills': [('S01', 'Go'), ('S02', 'MySQL'), ('S03', 'Redis'), ('S04', 'Kafka'), ('S05', 'Docker'), ('S06', 'Linux')],
}
if long_:
    D['work'].append(('字节跳动', '后端开发实习生', '2024.07 – 2024.09', [
      ('E07', '负责推荐服务的特征缓存，把热点特征从远程读取改为本地二级缓存，接口耗时下降约三成', ()),
      ('E08', '给特征服务补齐熔断与降级，下游故障时推荐接口仍能返回兜底结果', ()),
      ('E09', '整理特征服务的压测脚本和容量评估表，供大促前扩容参考', ())]))
    D['proj'].append(('在线评测系统', 'Go / Docker / Redis', '2023.10 – 2024.01', [
      ('E10', '用 Docker 隔离运行用户提交的代码，限制 CPU、内存和网络，单机并发评测 40 份', ()),
      ('E11', '评测任务进 Redis 队列，评测机按负载领取，宕机的任务超时后重新入队', ())]))
if long2:
    D['work'].append(('小红书', '服务端开发实习生', '2024.01 – 2024.03', [
      ('E12', '参与评论服务的分库分表迁移，写了双写校验脚本，迁移期间没有丢数据', ()),
      ('E13', '把评论计数从实时聚合改为异步更新，热点笔记的评论接口不再超时', ()),
      ('E14', '补齐评论服务的单元测试，核心模块覆盖率从 40% 提到 75%', ())]))
    D['proj'].append(('日志检索服务', 'Go / Elasticsearch / Kafka', '2023.03 – 2023.06', [
      ('E15', '把各服务日志经 Kafka 汇入 Elasticsearch，按服务和请求号检索，排查线上问题从翻机器变成一次查询', ()),
      ('E16', '按天滚动索引并设置冷热分层，保留 30 天日志的存储占用下降一半', ())]))
    D['award'] += [('国家励志奖学金', '', '2024.10'), ('校级优秀学生', '', '2024.06')]
    D['work'].append(('快手', '后端开发实习生', '2023.07 – 2023.09', [
      ('E17', '参与直播礼物结算服务的对账改造，按小时生成对账单，差错从人工排查改为自动报警', ()),
      ('E18', '给结算接口加幂等键，重复回调不再产生重复入账', ()),
      ('E19', '把结算任务从定时脚本迁到任务队列，失败的任务自动重试并留下记录', ())]))
    D['proj'].append(('课程表小程序', '微信小程序 / Go / MySQL', '2022.10 – 2022.12', [
      ('E20', '从教务系统导入课表并按周展示，学期内服务了本院 800 多名同学', ()),
      ('E21', '用 Redis 缓存课表查询结果，开学第一周的高峰期没有出现超时', ()),
      ('E22', '整理了接口文档和部署脚本，交给下一届同学继续维护', ())]))
    D['proj'].append(('图书馆座位预约', 'Go / Redis / Vue', '2022.03 – 2022.06', [
      ('E23', '用 Redis 的原子操作做座位锁定，早八点抢座高峰没有出现一座多约', ()),
      ('E24', '超时未签到的座位自动释放，释放记录可查，减少了占座投诉', ()),
      ('E25', '写了压测脚本模拟 2000 人同时抢座，找出并修掉了两处慢查询', ())]))
    D['work'].append(('学院网络中心', '运维助理', '2022.09 – 2023.06', [
      ('E26', '维护学院机房的 40 台服务器，写了巡检脚本，每天自动汇总磁盘和内存告警', ()),
      ('E27', '把实验课环境做成统一镜像，新学期装机时间从两天缩到半天', ())]))
    D['proj'].append(('校园失物招领平台', 'Go / MySQL / Vue', '2021.10 – 2021.12', [
      ('E28', '按物品类别和地点检索失物，配合图片相似度给出可能的匹配', ()),
      ('E29', '上线一学期登记失物 600 多件，找回率约四成', ()),
      ('E30', '给管理后台加了操作日志，认领纠纷可以按记录核对', ())]))
skills = '、'.join(link('cv://item/' + i, tex(s)) for i, s in D['skills'])
def items(bs): return r'\begin{itemize}' + ''.join(r'\item ' + bullet(*b) for b in bs) + r'\end{itemize}'

# 只用本机验证过的系统字体：宋体、冬青黑体、Times New Roman；按文件路径加载
F = '/System/Library/Fonts/Supplemental/'
CJK_SERIF_HEIBOLD = r'\setCJKmainfont{Songti.ttc}[Path=%s,UprightFeatures={FontIndex=6},BoldFont=../Hiragino Sans GB.ttc,BoldFeatures={FontIndex=2},ItalicFont=Songti.ttc,ItalicFeatures={FontIndex=6},BoldItalicFont=../Hiragino Sans GB.ttc,BoldItalicFeatures={FontIndex=2}]' % F
CJK_SANS = r'\setCJKsansfont{Hiragino Sans GB.ttc}[Path=/System/Library/Fonts/,UprightFeatures={FontIndex=0},BoldFont=Hiragino Sans GB.ttc,BoldFeatures={FontIndex=2},ItalicFont=Hiragino Sans GB.ttc,ItalicFeatures={FontIndex=0},BoldItalicFont=Hiragino Sans GB.ttc,BoldItalicFeatures={FontIndex=2}]'
FAMILIES = (r'\setCJKfamilyfont{zhsong}{Songti.ttc}[Path=%s,UprightFeatures={FontIndex=6},BoldFont=Songti.ttc,BoldFeatures={FontIndex=1},ItalicFont=Songti.ttc,ItalicFeatures={FontIndex=6},BoldItalicFont=Songti.ttc,BoldItalicFeatures={FontIndex=1}]' % F + '\n' +
            r'\setCJKfamilyfont{zhhei}{Hiragino Sans GB.ttc}[Path=/System/Library/Fonts/,UprightFeatures={FontIndex=0},BoldFont=Hiragino Sans GB.ttc,BoldFeatures={FontIndex=2},ItalicFont=Hiragino Sans GB.ttc,ItalicFeatures={FontIndex=0},BoldItalicFont=Hiragino Sans GB.ttc,BoldItalicFeatures={FontIndex=2}]' + '\n' +
            r'\def\songti{\CJKfamily{zhsong}}\def\heiti{\CJKfamily{zhhei}}\def\kaishu{\CJKfamily{zhsong}}\def\fangsong{\CJKfamily{zhsong}}')
TIMES = r'\setmainfont{Times New Roman.ttf}[Path=%s,BoldFont=Times New Roman Bold.ttf,ItalicFont=Times New Roman Italic.ttf,BoldItalicFont=Times New Roman Bold Italic.ttf]' % F

DENSITY = {  # 经典模板的两档收紧：先收段距和行距，再收边距和字号
 1: r'\linespread{0.96}\setlist{noitemsep,topsep=0.1em}\titlespacing*{\section}{0cm}{*0.6}{*0.6}\titlespacing*{\subsection}{0cm}{*0.6}{*0.3}',
 2: r'\linespread{0.93}\setlist{noitemsep,topsep=0em}\titlespacing*{\section}{0cm}{*0.4}{*0.4}\titlespacing*{\subsection}{0cm}{*0.4}{*0.2}\newgeometry{left=0.6in,right=0.6in,top=0.4in,bottom=0.4in}\fontsize{10.5}{13}\selectfont',
}
out = []
if key == 'hijiangtao':  # hijiangtao/resume（MIT）：居中姓名、小型大写标题加横线
    out += [r'\documentclass{resume}', r'\usepackage{xeCJK}', CJK_SERIF_HEIBOLD, CJK_SANS, FAMILIES,
            r'\usepackage{linespacing_fix}', r'\usepackage[hidelinks]{hyperref}', r'\begin{document}', DENSITY.get(density, ''), r'\pagenumbering{gobble}',
            r'\name{%s}' % tex(D['name']),
            r'\contactInfo{%s}{%s}{%s}{%s}' % (tex(D['phone']), tex(D['email']), tex(D['intent']), tex(D['github'])),
            r'\section{教育背景}']
    for sch, maj, deg, d, note in D['edu']:
        out += [r'\datedsubsection{\textbf{%s}，%s，\textit{%s}}%s' % (tex(sch), tex(maj), tex(deg), dates(d)), tex(note)]
    out.append(r'\section{实习经历}')
    for org, role, d, bs in D['work']:
        out += [r'\datedsubsection{\textbf{%s}，%s}%s' % (tex(org), tex(role), dates(d)), items(bs)]
    out.append(r'\section{项目经历}')
    for nm, stack, d, bs in D['proj']:
        out += [r'\datedsubsection{\textbf{%s}，%s}%s' % (tex(nm), tex(stack), dates(d)), items(bs)]
    out.append(r'\section{竞赛获奖}')
    for nm, lv, d in D['award']: out.append(r'\datedline{%s}%s' % ('，'.join(tex(x) for x in (nm, lv) if x), dates(d)))
    out += [r'\section{技术能力}', skills, r'\end{document}']

elif key == 'moderncv':  # geekplux/cv_resume（MIT，基于 moderncv）：左侧日期栏、蓝色
    out += [r'\documentclass[11pt,a4paper]{moderncv}', r'\moderncvstyle[nosymbols]{classic}', r'\moderncvcolor{blue}',
            r'\usepackage[slantfont,boldfont]{xeCJK}', TIMES,
            r'\setCJKmainfont{Songti.ttc}[Path=%s,UprightFeatures={FontIndex=6},BoldFont=../Hiragino Sans GB.ttc,BoldFeatures={FontIndex=2},ItalicFont=Songti.ttc,ItalicFeatures={FontIndex=6},BoldItalicFont=../Hiragino Sans GB.ttc,BoldItalicFeatures={FontIndex=2}]' % F,
            r'\setCJKsansfont{Songti.ttc}[Path=%s,UprightFeatures={FontIndex=6},BoldFont=../Hiragino Sans GB.ttc,BoldFeatures={FontIndex=2},ItalicFont=Songti.ttc,ItalicFeatures={FontIndex=6},BoldItalicFont=../Hiragino Sans GB.ttc,BoldItalicFeatures={FontIndex=2}]' % F,
            r'\usepackage[scale=%s]{geometry}' % {0: '0.86', 1: '0.88', 2: '0.9'}[density],
            r'\name{%s}{}' % tex(D['name']), r'\title{%s}' % tex(D['intent']),
            r'\phone[mobile]{%s}' % tex(D['phone']), r'\email{%s}' % tex(D['email']), r'\homepage{%s}' % tex(D['github']),
            r'\begin{document}', {0: '', 1: r'\linespread{0.95}\selectfont\renewcommand*{\separatorcolumnwidth}{0.02\textwidth}', 2: r'\linespread{0.92}\fontsize{10}{12}\selectfont'}[density], r'\makecvtitle', r'\section{教育经历}']
    for sch, maj, deg, d, note in D['edu']: out.append(r'\cventry%s{%s}{%s}{%s}{}{%s}' % (dates(d), tex(deg), tex(sch), tex(maj), tex(note)))
    out.append(r'\section{实习经历}')
    for org, role, d, bs in D['work']: out.append(r'\cventry%s{%s}{%s}{}{}{%s}' % (dates(d), tex(role), tex(org), items(bs)))
    out.append(r'\section{项目经历}')
    for nm, stack, d, bs in D['proj']: out.append(r'\cventry%s{%s}{%s}{}{}{%s}' % (dates(d), tex(nm), tex(stack), items(bs)))
    out.append(r'\section{竞赛获奖}')
    for nm, lv, d in D['award']: out.append(r'\cvitem%s{%s，%s}' % (dates(d), tex(nm), tex(lv)))
    out += [r'\section{技术能力}', r'\cvitem{}{%s}' % skills, r'\end{document}']

elif key == 'deedy':  # dyweb/Deedy-Resume-for-Chinese（Apache-2.0）：两栏，左栏教育、技能、获奖，右栏经历
    out += [r'\documentclass[]{deedy-cn}', r'\begin{document}', r'\cvdensity{%d}' % density,
            r'\namesection{%s}{}{%s}' % (tex(D['name']), r' \textbar{} '.join(tex(x) for x in (D['intent'], D['phone'], D['email'], D['github']))),
            r'\begin{paracol}{2}', r'\section{教育经历}', r'\sectionsep']
    for sch, maj, deg, d, note in D['edu']:
        out += [r'\subsection{%s}' % tex(sch), r'\descript{%s，%s}' % (tex(deg), tex(maj)), r'\location{%s}' % dates(d), r'{\fontsize{\cvbody}{1.3\dimexpr\cvbody\relax}\selectfont %s\par}' % tex(note), r'\sectionsep']
    out += [r'\section{技术能力}', r'\sectionsep', r'{\raggedright %s\par}' % skills.replace('、', r' \textbullet{} '), r'\sectionsep', r'\section{竞赛获奖}', r'\sectionsep']
    for nm, lv, d in D['award']:
        out += [r'\subsection{%s}' % tex(nm)] + ([r'\descript{%s}' % tex(lv)] if lv else []) + [r'\location{%s}' % dates(d), r'\sectionsep']
    out += [r'\switchcolumn', r'\section{实习经历}', r'\sectionsep']
    for org, role, d, bs in D['work']:
        out += [r'\runsubsection{%s}' % tex(org), r'\descript{%s}' % tex(role), r'\location{%s}' % dates(d), r'\begin{tightemize}' + ''.join(r'\item ' + bullet(*b) for b in bs) + r'\end{tightemize}', r'\sectionsep']
    out += [r'\section{项目经历}', r'\sectionsep']
    for nm, stack, d, bs in D['proj']:
        out += [r'\runsubsection{%s}' % tex(nm), r'\descript{%s}' % tex(stack), r'\location{%s}' % dates(d), r'\begin{tightemize}' + ''.join(r'\item ' + bullet(*b) for b in bs) + r'\end{tightemize}', r'\sectionsep']
    out += [r'\end{paracol}', r'\end{document}']

elif key == 'liweitianux':  # liweitianux/resume（类文件 LPPL 1.3c）：左侧日期栏加竖线，深蓝标题
    out += [r'\documentclass[zh]{lwt-resume}', r'\fileinfo{}', r'\name{%s}{}' % tex(D['name']), r'\tagline{%s}' % tex(D['intent']),
            r'\profile{\mobile{%s}\email{%s}\github{%s}}' % (tex(D['phone']), tex(D['email']), tex(D['github'].replace('github.com/', ''))),
            r'\begin{document}', r'\cvdensity{%d}' % density, r'\makeheader', r'\sectionTitle{教育背景}{}', r'\begin{educations}']
    for sch, maj, deg, d, note in D['edu']:
        a, b = [tex(x) for x in d.split(' – ')]
        out += [r'\education{%s}[%s]{%s}{%s}{%s}{%s}' % (a, b, tex(sch), tex(maj), tex(deg), tex(note))]
    out += [r'\end{educations}', r'\sectionTitle{实习经历}{}', r'\begin{experiences}']
    for k, (org, role, d, bs) in enumerate(D['work']):
        a, b = [tex(x) for x in d.split(' – ')]
        if k: out.append(r'\separator{0.5ex}')
        out.append(r'\experience[%s]{%s}{{\textbf{%s}} \textbullet{} %s}[%s]' % (a, b, tex(org), tex(role), items(bs)))
    out += [r'\end{experiences}', r'\sectionTitle{项目经历}{}', r'\begin{experiences}']
    for k, (nm, stack, d, bs) in enumerate(D['proj']):
        a, b = [tex(x) for x in d.split(' – ')]
        if k: out.append(r'\separator{0.5ex}')
        out.append(r'\experience[%s]{%s}{{\textbf{%s}} \textbullet{} %s}[%s]' % (a, b, tex(nm), tex(stack), items(bs)))
    out += [r'\end{experiences}', r'\sectionTitle{竞赛获奖}{}', r'\begin{competences}']
    for nm, lv, d in D['award']: out.append(r'\comptence{%s}{%s}' % (tex(d), '，'.join(tex(x) for x in (nm, lv) if x)))
    out += [r'\end{competences}', r'\sectionTitle{技术能力}{}', r'\begin{competences}', r'\comptence{技能}{%s}' % skills, r'\end{competences}', r'\end{document}']

elif key == 'typst':  # OrangeX4/Chinese-Resume-in-Typst（仓库没有许可证）：深蓝标题、日期侧栏
    def ts(x):  # Typst 字符串字面量：只转义反斜杠和双引号，去掉控制字符；正文一律走字符串，不进标记模式
        return '"' + ''.join({'\\': '\\\\', '"': '\\"'}.get(ch, ch) for ch in x if ch >= ' ') + '"'
    def tlink(uri, x): return ('#mk(%s, %s)' % (ts(uri), ts(x))) if preview else ('#%s' % ts(x))
    def tbullet(bid, text, claims=()):
        segs, rest, n = [], text, 0
        for cid, frag in claims:
            i = rest.index(frag)
            if i: segs.append(tlink('cv://item/%s/%d' % (bid, n), rest[:i])); n += 1
            segs.append(tlink('cv://claim/' + cid, frag)); rest = rest[i + len(frag):]
        if rest: segs.append(tlink('cv://item/%s/%d' % (bid, n), rest))
        return ''.join(segs)
    def tdates(d): return 'date[#%s]' % ts(d)
    TD = {0: '', 1: 'size: 9.6pt, leading: 0.6em,', 2: 'size: 9.2pt, leading: 0.55em, margin: (top: 1.1cm, bottom: 1.2cm, left: 1.5cm, right: 1.5cm),'}
    out += ['#import "template.typ": *',
            '#let theme-color = rgb("#26267d")',
            '// 预览标记：链接只为留下矩形，字色跟随原文',
            '#let mk(uri, s, fill: black) = link(uri, text(fill: fill, s))',
            '#show: resume.with(theme-color: theme-color, header-center: true, %s)[' % TD[density],
            '  = #%s' % ts(D['name']),
            '  #info(color: theme-color, (content: %s), (content: %s, link: %s), (content: %s, link: %s))' % (
                ts(D['phone']), ts(D['email']), ts('mailto:' + D['email']), ts(D['github']), ts('https://' + D['github'])),
            '][',
            '  #align(center)[#%s]' % ts(D['intent']),
            ']', '', '== 教育背景', '']
    for sch, maj, deg, d, note in D['edu']:
        a, b = d.split(' – ')
        out += ['#sidebar(with-line: true, side-width: 12%%)[#%s\n\n#%s][#strong(%s) · #%s · #%s\n\n#%s]' % (ts(b), ts(a), ts(sch), ts(maj), ts(deg), ts(note)), '']
    out += ['== 实习经历', '']
    for org, role, d, bs in D['work']:
        out += ['#item([#strong(%s)], [#strong(%s)], %s)' % (ts(org), ts(role), tdates(d)), ''] + ['- ' + tbullet(*bb) for bb in bs] + ['']
    out += ['== 项目经历', '']
    for nm, stack, d, bs in D['proj']:
        out += ['#item([#strong(%s)], [#%s], %s)' % (ts(nm), ts(stack), tdates(d)), ''] + ['- ' + tbullet(*bb) for bb in bs] + ['']
    out += ['== 竞赛获奖', '']
    for nm, lv, d in D['award']: out += ['#item([#strong(%s)], [#%s], %s)' % (ts(nm), ts(lv), tdates(d)), '']
    tskills = '、'.join(tlink('cv://item/' + i, s) for i, s in D['skills'])
    out += ['== 技术能力', '', tskills, '']

name = 'main' + ('-prev' if preview else '') + ('-long2' if long2 else '-long' if long_ else '') + ('-d%d' % density if density else '')
open('/tmp/cv-tpl-work/%s/%s.%s' % (key, name, 'typ' if key == 'typst' else 'tex'), 'w').write('\n'.join(out) + '\n')
print(name)
