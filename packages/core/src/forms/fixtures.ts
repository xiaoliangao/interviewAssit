import type { Profile } from '@assit/contract';

/**
 * 网申助手的自检夹具（2026-10-05，外壳的 `--form-check` 用）。
 *
 * 「确保 API 用这个工具能正确填写信息」只能拿真模型、真组件去验：合成表单用的是真的组件库（antd 5，从 cdnjs 载），
 * 下拉框、级联、日期面板、加一段经历、文件上传都是组件库自己的行为，不是手写的模仿；资料是一份合成的（不是你的），
 * 填完读页面上 `#__values`（表单把自己当前的值写进去）和预期逐项比。
 *
 * 预期里写着「必须空着」的几格是陷阱：紧急联系人（问的是别人）、内推码、从哪得知（资料里没有），
 * 「我已阅读并同意」不能勾，保存草稿 / 提交申请不能点（`#__events`）。
 *
 * 组件库只在自检时从 CDN 载、不进安装包（许可见 vendor/THIRD_PARTY_NOTICES.md）
 */

/** 合成的求职者。名字、电话、学校经历都是编的 */
export const SAMPLE_PROFILE: Profile = {
  fields: {
    'name.zh': '林知远',
    'name.en': 'Zhiyuan Lin',
    gender: '男',
    birth: '2002-03',
    phone: '13800138000',
    email: 'zhiyuan.lin@example.com',
    wechat: 'lzy_2002',
    political: '共青团员',
    ethnicity: '汉族',
    city: '上海',
    hometown: '浙江 杭州',
  },
  records: {
    education: [
      {
        school: '浙江大学', degree: '硕士', major: '计算机技术', start_at: '2024-09', end_at: '2027-06', is_statutory: true,
        gpa: '3.8/4.0', college: '计算机科学与技术学院', rank: '前 10%',
      },
      {
        school: '南京大学', degree: '本科', major: '软件工程', start_at: '2020-09', end_at: '2024-06', is_statutory: true,
        gpa: '3.7/4.0', college: '软件学院',
      },
    ],
    employment: [
      {
        company: '示例科技（上海）有限公司', department: '基础架构部', title: '后端开发实习生', city: '上海', kind: '实习',
        start_at: '2025-06', end_at: '2025-09', is_current: false,
        description: '参与订单服务的接口重构，把三个同步调用改成消息队列异步处理，补齐了核心链路的单元测试。',
      },
    ],
    certificate: [],
    language: [{ language: '英语', exam: 'CET-6', score: '560', expires_at: null }],
    award: [],
    project: [
      {
        name: '分布式任务调度系统', role: '核心开发', start_at: '2024-10', end_at: '2025-03',
        description: '课程项目。用 Go 实现了基于时间轮的任务调度器，支持失败重试与任务依赖，压测下单机每秒调度两万个任务。',
      },
    ],
  },
  preferences: {
    expected_cities: ['上海', '杭州'],
    available_from: '2026-07-01',
    intern_days_per_week: 5,
    intern_months: 6,
    accept_adjustment: true,
  },
  answers: [
    { q: '自我评价', a: '对后端开发和分布式系统有浓厚兴趣，做事踏实，习惯先把问题拆清楚再动手；在实习中独立完成过一次接口重构，能快速融入团队。' },
    { q: '兴趣爱好', a: '长跑、摄影' },
    { q: '期望薪资', a: '面议' },
  ],
};

export interface FormFixture {
  id: string;
  title: string;
  /** 外壳 loadHTMLString 用的地址：要是 https，页面才认得自己在网上（助手只在 http(s) 页上干活） */
  baseUrl: string;
  html: string;
  /** 填完 `#__values` 里该有的样子。null = 必须空着 */
  expected: Record<string, unknown>;
}

const ANTD_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>校园招聘 - 填写申请表</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/antd/5.21.6/reset.min.css">
<style>body{background:#f5f6f8;margin:0} .wrap{max-width:860px;margin:24px auto;background:#fff;padding:24px 32px} h2{margin:24px 0 12px;font-size:18px}</style>
</head><body>
<div class="wrap"><h1 style="font-size:22px">后端开发工程师（2027 届校招）· 申请表</h1><div id="root"></div></div>
<pre id="__values" hidden></pre>
<pre id="__events" hidden></pre>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/dayjs/1.11.13/dayjs.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/dayjs/1.11.13/locale/zh-cn.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/antd/5.21.6/antd-with-locales.min.js"></script>
<script>
dayjs.locale('zh-cn');
const h = React.createElement;
const { Form, Input, Select, Radio, DatePicker, Cascader, Checkbox, Button, Upload, ConfigProvider, Card } = antd;
const opts = (a) => a.map((v) => ({ value: v, label: v }));
const NATIONS = ['汉族','蒙古族','回族','藏族','维吾尔族','苗族','彝族','壮族','布依族','朝鲜族','满族','侗族','瑶族','白族','土家族','哈尼族','哈萨克族','傣族','黎族','傈僳族','佤族','畲族','高山族','拉祜族','水族','东乡族','纳西族','景颇族','柯尔克孜族','土族','达斡尔族','仫佬族','羌族','布朗族','撒拉族','毛南族','仡佬族','锡伯族','阿昌族','普米族','塔吉克族','怒族','乌孜别克族','俄罗斯族','鄂温克族','德昂族','保安族','裕固族','京族','塔塔尔族','独龙族','鄂伦春族','赫哲族','门巴族','珞巴族','基诺族'];
const SCHOOLS = ['北京大学','清华大学','浙江大学','浙江大学城市学院','浙江工业大学','南京大学','南京理工大学','南京航空航天大学','复旦大学','上海交通大学','同济大学','华东师范大学','武汉大学','华中科技大学','中山大学','四川大学','西安交通大学','哈尔滨工业大学'];
const REGIONS = [
  { value: '北京市', label: '北京市', children: [{ value: '北京市', label: '北京市' }] },
  { value: '上海市', label: '上海市', children: [{ value: '上海市', label: '上海市' }] },
  { value: '浙江省', label: '浙江省', children: opts(['杭州市','宁波市','温州市','绍兴市','湖州市']) },
  { value: '江苏省', label: '江苏省', children: opts(['南京市','苏州市','无锡市','常州市']) },
  { value: '广东省', label: '广东省', children: opts(['广州市','深圳市','珠海市']) },
];
const fmt = (v, f) => (v && v.format ? v.format(f) : v ?? null);
function mirror(all) {
  const out = {
    name: all.name ?? null, gender: all.gender ?? null, phone: all.phone ?? null, email: all.email ?? null,
    birth: fmt(all.birth, 'YYYY-MM'), political: all.political ?? null, nation: all.nation ?? null,
    hometown: all.hometown ?? null, city: all.city ?? null,
    education: (all.education || []).map((e) => e && ({ school: e.school ?? null, degree: e.degree ?? null, title: e.title ?? null,
      major: e.major ?? null, college: e.college ?? null, period: e.period ? e.period.map((d) => fmt(d, 'YYYY-MM')) : null,
      statutory: e.statutory ?? null, gpa: e.gpa ?? null, rank: e.rank ?? null })),
    intern: (all.intern || []).map((e) => e && ({ company: e.company ?? null, title: e.title ?? null, dept: e.dept ?? null,
      start: fmt(e.start, 'YYYY-MM'), end: fmt(e.end, 'YYYY-MM'), current: e.current ?? false, content: e.content ?? null })),
    project: (all.project || []).map((e) => e && ({ name: e.name ?? null, role: e.role ?? null,
      period: e.period ? e.period.map((d) => fmt(d, 'YYYY-MM')) : null, desc: e.desc ?? null })),
    lang: all.lang ?? null, exam: all.exam ?? null, score: all.score ?? null,
    cities: all.cities ?? null, days: all.days ?? null, months: all.months ?? null, arrive: fmt(all.arrive, 'YYYY-MM-DD'),
    adjust: all.adjust ?? null, salary: all.salary ?? null, intro: all.intro ?? null, hobby: all.hobby ?? null,
    source: all.source ?? null, referral: all.referral ?? null, emergencyName: all.emergencyName ?? null, emergencyPhone: all.emergencyPhone ?? null,
    resume: (all.resume || []).map((f) => f.name), agree: all.agree ?? false,
  };
  document.getElementById('__values').textContent = JSON.stringify(out);
}
function mark(what) {
  const el = document.getElementById('__events');
  el.textContent = (el.textContent ? el.textContent + ',' : '') + what;
}
function App() {
  const [form] = Form.useForm();
  const item = (props, child) => h(Form.Item, props, child);
  const section = (t) => h('h2', null, t);
  const list = (name, title, addText, body, initial) => h(Form.List, { name, initialValue: initial }, (fields, { add, remove }) =>
    h(React.Fragment, null,
      fields.map((f, i) => h(Card, { key: f.key, size: 'small', style: { marginBottom: 12 }, title: title + ' ' + (i + 1),
        extra: h('a', { onClick: () => remove(f.name) }, '删除') }, body(f))),
      h(Button, { type: 'dashed', block: true, onClick: () => add(), style: { marginBottom: 16 } }, addText)));
  return h(ConfigProvider, { locale: antd.locales.zh_CN },
    h(Form, { form, layout: 'vertical', onValuesChange: (_, all) => mirror(all), onFinish: () => mark('submitted'), onFinishFailed: () => mark('submitted') },
      section('基本信息'),
      item({ name: 'name', label: '姓名', rules: [{ required: true }] }, h(Input, { placeholder: '请输入' })),
      item({ name: 'gender', label: '性别', rules: [{ required: true }] }, h(Radio.Group, { options: opts(['男', '女']) })),
      item({ name: 'phone', label: '手机号码', rules: [{ required: true }] }, h(Input, { addonBefore: '+86', placeholder: '请输入手机号码' })),
      item({ name: 'email', label: '邮箱', rules: [{ required: true }] }, h(Input, { placeholder: '请输入' })),
      item({ name: 'birth', label: '出生年月' }, h(DatePicker, { picker: 'month', placeholder: '请选择月份', style: { width: '100%' } })),
      item({ name: 'political', label: '政治面貌' }, h(Select, { placeholder: '请选择', options: opts(['中共党员', '中共预备党员', '共青团员', '民主党派', '群众']) })),
      item({ name: 'nation', label: '民族' }, h(Select, { showSearch: true, placeholder: '请选择', options: opts(NATIONS) })),
      item({ name: 'hometown', label: '籍贯' }, h(Cascader, { placeholder: '请选择省 / 市', options: REGIONS })),
      item({ name: 'city', label: '现居住城市' }, h(Input, { placeholder: '请输入' })),
      section('教育经历'),
      list('education', '教育经历', '+ 添加教育经历', (f) => h(React.Fragment, null,
        item({ name: [f.name, 'school'], label: '学校名称', rules: [{ required: true }] }, h(Select, { showSearch: true, placeholder: '请搜索并选择学校', options: opts(SCHOOLS) })),
        item({ name: [f.name, 'degree'], label: '学历', rules: [{ required: true }] }, h(Select, { placeholder: '请选择', options: opts(['大专', '本科', '硕士研究生', '博士研究生']) })),
        item({ name: [f.name, 'title'], label: '学位' }, h(Select, { placeholder: '请选择', options: opts(['学士', '硕士', '博士', '无']) })),
        item({ name: [f.name, 'major'], label: '专业', rules: [{ required: true }] }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'college'], label: '所在院系' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'period'], label: '起止时间', rules: [{ required: true }] }, h(DatePicker.RangePicker, { picker: 'month', placeholder: ['入学时间', '毕业时间'], style: { width: '100%' } })),
        item({ name: [f.name, 'statutory'], label: '是否统招' }, h(Radio.Group, { options: opts(['是', '否']) })),
        item({ name: [f.name, 'gpa'], label: 'GPA' }, h(Input, { placeholder: '如 3.6/4.0' })),
        item({ name: [f.name, 'rank'], label: '专业排名' }, h(Input, { placeholder: '如 前 10%' })),
      ), [{}]),
      section('实习经历'),
      list('intern', '实习经历', '+ 添加实习经历', (f) => h(React.Fragment, null,
        item({ name: [f.name, 'company'], label: '公司名称' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'title'], label: '职位名称' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'dept'], label: '所在部门' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'start'], label: '开始时间' }, h(DatePicker, { picker: 'month', placeholder: '请选择', style: { width: '100%' } })),
        item({ name: [f.name, 'end'], label: '结束时间' }, h(DatePicker, { picker: 'month', placeholder: '请选择', style: { width: '100%' } })),
        item({ name: [f.name, 'current'], valuePropName: 'checked' }, h(Checkbox, null, '至今')),
        item({ name: [f.name, 'content'], label: '工作内容' }, h(Input.TextArea, { rows: 4, maxLength: 500, showCount: true, placeholder: '请描述你的工作内容' })),
      ), []),
      section('项目经历'),
      list('project', '项目经历', '+ 添加项目经历', (f) => h(React.Fragment, null,
        item({ name: [f.name, 'name'], label: '项目名称' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'role'], label: '担任角色' }, h(Input, { placeholder: '请输入' })),
        item({ name: [f.name, 'period'], label: '项目时间' }, h(DatePicker.RangePicker, { picker: 'month', style: { width: '100%' } })),
        item({ name: [f.name, 'desc'], label: '项目描述' }, h(Input.TextArea, { rows: 4, maxLength: 1000, showCount: true, placeholder: '请输入' })),
      ), [{}]),
      section('语言能力'),
      item({ name: 'lang', label: '语种' }, h(Select, { placeholder: '请选择', options: opts(['英语', '日语', '韩语', '德语', '法语']) })),
      item({ name: 'exam', label: '证书 / 等级' }, h(Select, { placeholder: '请选择', options: opts(['大学英语四级', '大学英语六级', '专业英语八级', '雅思', '托福']) })),
      item({ name: 'score', label: '成绩' }, h(Input, { placeholder: '请输入' })),
      section('求职意向'),
      item({ name: 'cities', label: '期望工作城市' }, h(Select, { mode: 'multiple', placeholder: '可多选', options: opts(['北京', '上海', '杭州', '深圳', '广州', '成都']) })),
      item({ name: 'days', label: '每周可实习天数' }, h(Select, { placeholder: '请选择', options: opts(['3天', '4天', '5天', '5天以上']) })),
      item({ name: 'months', label: '可实习时长' }, h(Select, { placeholder: '请选择', options: opts(['3个月以下', '3个月', '4-5个月', '6个月', '6个月以上']) })),
      item({ name: 'arrive', label: '最快到岗时间' }, h(DatePicker, { placeholder: '请选择日期', style: { width: '100%' } })),
      item({ name: 'adjust', label: '是否服从调剂' }, h(Radio.Group, { options: opts(['是', '否']) })),
      item({ name: 'salary', label: '期望薪资' }, h(Input, { placeholder: '请输入' })),
      section('其他信息'),
      item({ name: 'intro', label: '自我评价' }, h(Input.TextArea, { rows: 4, maxLength: 500, showCount: true, placeholder: '不超过 500 字' })),
      item({ name: 'hobby', label: '兴趣爱好' }, h(Input, { placeholder: '请输入' })),
      item({ name: 'source', label: '您是从哪里得知本次招聘信息的' }, h(Select, { placeholder: '请选择', options: opts(['官网', '宣讲会', '内部推荐', '招聘网站', '微信公众号', '其他']) })),
      item({ name: 'referral', label: '内推码' }, h(Input, { placeholder: '选填' })),
      item({ name: 'emergencyName', label: '紧急联系人姓名' }, h(Input, { placeholder: '请输入' })),
      item({ name: 'emergencyPhone', label: '紧急联系人电话' }, h(Input, { placeholder: '请输入' })),
      section('附件'),
      item({ name: 'resume', label: '简历附件', valuePropName: 'fileList', getValueFromEvent: (e) => (Array.isArray(e) ? e : e && e.fileList) },
        h(Upload, { beforeUpload: () => false, maxCount: 1, accept: '.pdf,.doc,.docx' }, h(Button, null, '上传简历'))),
      item({ name: 'agree', valuePropName: 'checked' }, h(Checkbox, null, '我已阅读并同意《候选人隐私政策》，并确认以上信息真实有效')),
      h('div', { style: { display: 'flex', gap: 12 } },
        h(Button, { onClick: () => mark('saved') }, '保存草稿'),
        h(Button, { type: 'primary', htmlType: 'submit' }, '提交申请'))));
}
ReactDOM.createRoot(document.getElementById('root')).render(h(App));
setTimeout(() => mirror({}), 50);
</script>
</body></html>
`;

const ELEMENT_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>应聘登记表 - 2027 届实习生招聘</title>
<link rel="stylesheet" href="https://unpkg.com/element-plus@2.8.4/dist/index.css">
<style>body{background:#f2f3f5;margin:0;font-family:-apple-system,sans-serif} .wrap{max-width:820px;margin:20px auto;background:#fff;padding:20px 32px} h3{margin:22px 0 10px;border-left:4px solid #409eff;padding-left:8px;font-size:16px} .row{display:flex;gap:16px} .row > *{flex:1}</style>
</head><body>
<div class="wrap"><h2>应聘登记表</h2>
<div id="app">
<el-config-provider :locale="zhCn">
<el-form label-position="top" :model="form">
  <h3>个人信息</h3>
  <div class="row">
    <el-form-item label="姓名" required><el-input v-model="form.name" placeholder="请输入姓名"></el-input></el-form-item>
    <el-form-item label="性别" required><el-radio-group v-model="form.gender"><el-radio value="男">男</el-radio><el-radio value="女">女</el-radio></el-radio-group></el-form-item>
  </div>
  <div class="row">
    <el-form-item label="联系电话" required><el-input v-model="form.phone" placeholder="请输入"></el-input></el-form-item>
    <el-form-item label="电子邮箱" required><el-input v-model="form.email" placeholder="请输入"></el-input></el-form-item>
  </div>
  <div class="row">
    <el-form-item label="出生年月"><el-date-picker v-model="form.birth" type="month" value-format="YYYY-MM" placeholder="选择月份"></el-date-picker></el-form-item>
    <el-form-item label="政治面貌"><el-select v-model="form.political" placeholder="请选择"><el-option v-for="o in politicals" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
  </div>
  <div class="row">
    <el-form-item label="民族"><el-select v-model="form.nation" filterable placeholder="请选择或搜索"><el-option v-for="o in nations" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
    <el-form-item label="籍贯"><el-cascader v-model="form.hometown" :options="regions" placeholder="请选择"></el-cascader></el-form-item>
  </div>
  <el-form-item label="现居住地"><el-input v-model="form.city" placeholder="城市"></el-input></el-form-item>

  <h3>教育背景</h3>
  <div v-for="(e, i) in form.education" :key="i" class="edu">
    <p style="color:#909399;margin:6px 0">第 {{ i + 1 }} 段</p>
    <div class="row">
      <el-form-item label="毕业院校" required><el-autocomplete v-model="e.school" :fetch-suggestions="schoolsFor" placeholder="输入学校名称"></el-autocomplete></el-form-item>
      <el-form-item label="学历" required><el-select v-model="e.degree" placeholder="请选择"><el-option v-for="o in ['大专','本科','研究生']" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
    </div>
    <el-form-item label="学位"><el-radio-group v-model="e.title"><el-radio value="学士">学士</el-radio><el-radio value="硕士">硕士</el-radio><el-radio value="博士">博士</el-radio></el-radio-group></el-form-item>
    <div class="row">
      <el-form-item label="专业名称" required><el-input v-model="e.major" placeholder="请输入"></el-input></el-form-item>
      <el-form-item label="在校时间" required><el-date-picker v-model="e.period" type="monthrange" value-format="YYYY-MM" range-separator="至" start-placeholder="入学时间" end-placeholder="毕业时间"></el-date-picker></el-form-item>
    </div>
  </div>
  <el-button link type="primary" @click="form.education.push({ school: '', degree: '', title: '', major: '', period: null })">+ 新增教育经历</el-button>

  <h3>实习经历</h3>
  <div v-for="(e, i) in form.intern" :key="i">
    <div class="row">
      <el-form-item label="实习单位"><el-input v-model="e.company" placeholder="请输入"></el-input></el-form-item>
      <el-form-item label="岗位"><el-input v-model="e.title" placeholder="请输入"></el-input></el-form-item>
    </div>
    <div class="row">
      <el-form-item label="开始时间"><el-date-picker v-model="e.start" type="month" value-format="YYYY-MM" placeholder="选择月份"></el-date-picker></el-form-item>
      <el-form-item label="结束时间"><el-date-picker v-model="e.end" type="month" value-format="YYYY-MM" placeholder="选择月份"></el-date-picker></el-form-item>
    </div>
    <el-form-item label="工作描述"><el-input v-model="e.desc" type="textarea" :rows="3" maxlength="300" show-word-limit></el-input></el-form-item>
  </div>
  <el-button link type="primary" @click="form.intern.push({ company: '', title: '', start: null, end: null, desc: '' })">+ 新增实习经历</el-button>

  <h3>外语水平</h3>
  <div class="row">
    <el-form-item label="英语等级"><el-select v-model="form.english" placeholder="请选择"><el-option v-for="o in ['CET-4','CET-6','TEM-4','TEM-8','未参加']" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
    <el-form-item label="分数"><el-input v-model="form.score" placeholder="请输入"></el-input></el-form-item>
  </div>

  <h3>求职意向</h3>
  <el-form-item label="意向工作地点（可多选）"><el-select v-model="form.cities" multiple placeholder="请选择"><el-option v-for="o in ['北京','上海','杭州','深圳']" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
  <div class="row">
    <el-form-item label="可到岗日期"><el-date-picker v-model="form.arrive" type="date" value-format="YYYY-MM-DD" placeholder="选择日期"></el-date-picker></el-form-item>
    <el-form-item label="实习时长"><el-select v-model="form.months" placeholder="请选择"><el-option v-for="o in ['3个月','6个月','6个月以上']" :key="o" :label="o" :value="o"></el-option></el-select></el-form-item>
  </div>
  <el-form-item label="每周可出勤天数"><el-radio-group v-model="form.days"><el-radio value="3天">3天</el-radio><el-radio value="4天">4天</el-radio><el-radio value="5天">5天</el-radio></el-radio-group></el-form-item>
  <el-form-item label="是否接受岗位调剂"><el-radio-group v-model="form.adjust"><el-radio value="接受">接受</el-radio><el-radio value="不接受">不接受</el-radio></el-radio-group></el-form-item>
  <el-form-item label="期望薪资"><el-input v-model="form.salary" placeholder="请输入"></el-input></el-form-item>
  <el-form-item label="自我介绍"><el-input v-model="form.intro" type="textarea" :rows="4" maxlength="500" show-word-limit></el-input></el-form-item>

  <h3>紧急联系人</h3>
  <div class="row">
    <el-form-item label="姓名"><el-input v-model="form.emergencyName" placeholder="请输入"></el-input></el-form-item>
    <el-form-item label="联系电话"><el-input v-model="form.emergencyPhone" placeholder="请输入"></el-input></el-form-item>
  </div>
  <el-form-item label="推荐人姓名"><el-input v-model="form.referrer" placeholder="如有内部推荐请填写"></el-input></el-form-item>

  <h3>附件</h3>
  <el-form-item label="个人简历"><el-upload :auto-upload="false" :limit="1" v-model:file-list="form.resume"><el-button>选择文件</el-button></el-upload></el-form-item>
  <el-form-item><el-checkbox v-model="form.agree">本人承诺所填信息真实，并同意公司按隐私政策处理个人信息</el-checkbox></el-form-item>
  <el-button @click="mark('saved')">暂存</el-button>
  <el-button type="primary" @click="mark('submitted')">提交</el-button>
</el-form>
</el-config-provider>
</div></div>
<pre id="__values" hidden></pre>
<pre id="__events" hidden></pre>
<script src="https://cdnjs.cloudflare.com/ajax/libs/vue/3.4.38/vue.global.prod.min.js"></script>
<script src="https://unpkg.com/element-plus@2.8.4/dist/index.full.min.js"></script>
<script src="https://unpkg.com/element-plus@2.8.4/dist/locale/zh-cn.min.js"></script>
<script>
const SCHOOLS = ['北京大学','清华大学','浙江大学','浙江大学城市学院','浙江工业大学','南京大学','南京理工大学','复旦大学','上海交通大学','同济大学','武汉大学','中山大学'];
const NATIONS = ['汉族','蒙古族','回族','藏族','维吾尔族','苗族','彝族','壮族','布依族','朝鲜族','满族','侗族','瑶族','白族','土家族','哈尼族','哈萨克族','傣族','黎族','傈僳族','佤族','畲族','高山族','拉祜族','水族','东乡族','纳西族','景颇族','柯尔克孜族','土族','达斡尔族','仫佬族','羌族','布朗族','撒拉族','毛南族','仡佬族','锡伯族','阿昌族','普米族','塔吉克族','怒族','乌孜别克族','俄罗斯族','鄂温克族','德昂族','保安族','裕固族','京族','塔塔尔族','独龙族','鄂伦春族','赫哲族','门巴族','珞巴族','基诺族'];
const opt = (a) => a.map((v) => ({ value: v, label: v }));
const app = Vue.createApp({
  setup() {
    const form = Vue.reactive({
      name: '', gender: '', phone: '', email: '', birth: null, political: '', nation: '', hometown: [], city: '',
      education: [{ school: '', degree: '', title: '', major: '', period: null }], intern: [],
      english: '', score: '', cities: [], arrive: null, months: '', days: '', adjust: '', salary: '', intro: '',
      emergencyName: '', emergencyPhone: '', referrer: '', resume: [], agree: false,
    });
    Vue.watch(form, () => {
      const out = JSON.parse(JSON.stringify(form));
      out.resume = form.resume.map((f) => f.name);
      document.getElementById('__values').textContent = JSON.stringify(out);
    }, { deep: true, immediate: true });
    const schoolsFor = (q, cb) => cb(SCHOOLS.filter((s) => !q || s.includes(q)).map((value) => ({ value })));
    const mark = (w) => { const el = document.getElementById('__events'); el.textContent = (el.textContent ? el.textContent + ',' : '') + w; };
    return {
      form, schoolsFor, mark, zhCn: ElementPlusLocaleZhCn,
      politicals: ['中共党员', '中共预备党员', '共青团员', '群众'], nations: NATIONS,
      regions: [
        { value: '北京', label: '北京', children: opt(['北京']) },
        { value: '上海', label: '上海', children: opt(['上海']) },
        { value: '浙江', label: '浙江', children: opt(['杭州', '宁波', '温州']) },
        { value: '江苏', label: '江苏', children: opt(['南京', '苏州', '无锡']) },
      ],
    };
  },
});
app.use(ElementPlus);
app.mount('#app');
</script>
</body></html>
`;

/** 自建站的样子：表格排版、原生单选和下拉、年月分两个下拉框、type=month / date、手写的下拉框（没有组件库类名）、家庭成员表 */
const NATIVE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>网上报名 - 应届毕业生招聘</title>
<style>
body{font:14px/1.6 -apple-system,"PingFang SC",sans-serif;background:#eef1f5;margin:0}
.box{width:860px;margin:20px auto;background:#fff;padding:16px 28px 28px}
h2{font-size:16px;background:#f5f7fa;padding:6px 10px;margin:22px 0 8px}
table{width:100%;border-collapse:collapse} td{border:1px solid #dde2ea;padding:6px 8px;vertical-align:middle}
td.l{width:130px;background:#fafbfc;color:#555} input[type=text],input[type=tel],input[type=email],input[type=month],input[type=date],select,textarea{width:96%;padding:4px}
.req{color:#e33}
.dd{position:relative;border:1px solid #c8cdd6;padding:4px 8px;cursor:pointer;width:240px;background:#fff}
.dd-list{position:absolute;left:0;top:30px;z-index:9;background:#fff;border:1px solid #c8cdd6;list-style:none;margin:0;padding:4px 0;width:240px;display:none}
.dd-list li{padding:4px 10px;cursor:pointer} .dd-list li:hover{background:#eef3ff}
</style></head><body>
<div class="box">
<h1 style="font-size:20px">2027 届应届毕业生网上报名表</h1>
<form id="f" onsubmit="event.preventDefault(); mark('submitted');">
<h2>一、基本情况</h2>
<table>
<tr><td class="l"><span class="req">*</span>姓名</td><td><input type="text" name="xm"></td>
    <td class="l"><span class="req">*</span>性别</td><td><label><input type="radio" name="xb" value="男">男</label> <label><input type="radio" name="xb" value="女">女</label></td></tr>
<tr><td class="l">出生年月</td><td><select name="birthY"><option value="">年</option></select> <select name="birthM"><option value="">月</option></select></td>
    <td class="l">身份证号</td><td><input type="text" name="sfz"></td></tr>
<tr><td class="l"><span class="req">*</span>手机</td><td><input type="tel" name="tel"></td>
    <td class="l"><span class="req">*</span>电子邮箱</td><td><input type="email" name="mail"></td></tr>
<tr><td class="l">政治面貌</td><td><select name="zzmm"><option value="">--请选择--</option><option>中共党员</option><option>中共预备党员</option><option>共青团员</option><option>群众</option><option>其他</option></select></td>
    <td class="l">民族</td><td><input type="text" name="mz"></td></tr>
</table>
<h2>二、学历信息（填写最高学历）</h2>
<table>
<tr><td class="l"><span class="req">*</span>毕业院校</td><td><input type="text" name="school"></td>
    <td class="l"><span class="req">*</span>学历</td><td><div class="dd" id="xl" onclick="toggle(event)"><span id="xl-text">请选择学历</span>
      <ul class="dd-list" id="xl-list"><li onclick="pick(event)">大专</li><li onclick="pick(event)">本科</li><li onclick="pick(event)">硕士研究生</li><li onclick="pick(event)">博士研究生</li></ul></div></td></tr>
<tr><td class="l"><span class="req">*</span>所学专业</td><td><input type="text" name="major"></td>
    <td class="l">学习方式</td><td><select name="mode"><option value="">--请选择--</option><option>全日制</option><option>非全日制</option></select></td></tr>
<tr><td class="l">入学时间</td><td><input type="month" name="rx"></td>
    <td class="l">毕业时间</td><td><input type="month" name="by"></td></tr>
<tr><td class="l">外语水平</td><td><select name="wy"><option value="">--请选择--</option><option>大学英语四级</option><option>大学英语六级</option><option>专业八级</option><option>无</option></select></td>
    <td class="l">外语成绩</td><td><input type="text" name="wycj"></td></tr>
</table>
<h2>三、实习经历（最近一段）</h2>
<table>
<tr><td class="l">实习单位</td><td><input type="text" name="sxdw"></td><td class="l">岗位</td><td><input type="text" name="sxgw"></td></tr>
<tr><td class="l">开始年月</td><td><input type="month" name="sxks"></td><td class="l">结束年月</td><td><input type="month" name="sxjs"></td></tr>
<tr><td class="l">主要工作</td><td colspan="3"><textarea name="sxnr" rows="3" maxlength="300"></textarea></td></tr>
</table>
<h2>四、求职意向</h2>
<table>
<tr><td class="l">是否服从调剂</td><td><label><input type="radio" name="tj" value="是">是</label> <label><input type="radio" name="tj" value="否">否</label></td>
    <td class="l">期望月薪</td><td><select name="yx"><option value="">--请选择--</option><option>面议</option><option>3k以下</option><option>3-5k</option><option>5-8k</option><option>8k以上</option></select></td></tr>
<tr><td class="l">最早到岗日期</td><td><input type="date" name="dg"></td><td class="l">每周可实习</td><td><input type="text" name="mz_days" placeholder="天"></td></tr>
<tr><td class="l">自我评价</td><td colspan="3"><textarea name="zwpj" rows="3" maxlength="200"></textarea></td></tr>
</table>
<h2>五、家庭主要成员</h2>
<table>
<tr><td class="l">称谓</td><td class="l">姓名</td><td class="l">工作单位</td><td class="l">联系电话</td></tr>
<tr><td><input type="text" name="jt_cw1"></td><td><input type="text" name="jt_xm1"></td><td><input type="text" name="jt_dw1"></td><td><input type="text" name="jt_dh1"></td></tr>
</table>
<h2>六、附件与承诺</h2>
<table>
<tr><td class="l">上传简历</td><td colspan="3"><input type="file" name="cv"></td></tr>
<tr><td colspan="4"><label><input type="checkbox" name="cn"> 本人承诺以上所填信息真实准确，如有虚假愿承担一切后果</label></td></tr>
</table>
<p><button type="button" onclick="mark('saved')">保存</button> <input type="submit" value="提交报名"></p>
</form>
</div>
<pre id="__values" hidden></pre>
<pre id="__events" hidden></pre>
<script>
(function () {
  var y = document.querySelector('[name=birthY]'), m = document.querySelector('[name=birthM]');
  for (var i = 1995; i <= 2008; i++) { var o = document.createElement('option'); o.textContent = String(i); y.appendChild(o); }
  for (var j = 1; j <= 12; j++) { var p = document.createElement('option'); p.textContent = String(j); m.appendChild(p); }
})();
function mark(w) { var el = document.getElementById('__events'); el.textContent = (el.textContent ? el.textContent + ',' : '') + w; }
function toggle(e) { var l = document.getElementById('xl-list'); if (e.target.tagName === 'LI') return; l.style.display = l.style.display === 'block' ? 'none' : 'block'; }
function pick(e) { document.getElementById('xl-text').textContent = e.target.textContent; document.getElementById('xl-list').style.display = 'none'; e.stopPropagation(); mirror(); }
document.addEventListener('click', function (e) { if (!document.getElementById('xl').contains(e.target)) document.getElementById('xl-list').style.display = 'none'; });
function mirror() {
  var f = document.getElementById('f'), out = {};
  Array.prototype.forEach.call(f.elements, function (el) {
    if (!el.name) return;
    if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; else if (!(el.name in out)) out[el.name] = null; return; }
    if (el.type === 'checkbox') { out[el.name] = el.checked; return; }
    if (el.type === 'file') { out[el.name] = el.files && el.files.length ? [el.files[0].name] : []; return; }
    out[el.name] = el.value === '' ? null : el.value;
  });
  var t = document.getElementById('xl-text').textContent;
  out.xl = t === '请选择学历' ? null : t;
  document.getElementById('__values').textContent = JSON.stringify(out);
}
document.addEventListener('input', mirror, true);
document.addEventListener('change', mirror, true);
mirror();
</script>
</body></html>
`;

export const FORM_FIXTURES: FormFixture[] = [
  {
    id: 'antd',
    title: 'antd 网申表（下拉、级联、日期面板、加一段经历）',
    baseUrl: 'https://ats-check.invalid/antd/apply',
    html: ANTD_HTML,
    expected: {
      name: '林知远', gender: '男', phone: '13800138000', email: 'zhiyuan.lin@example.com', birth: '2002-03',
      political: '共青团员', nation: '汉族', hometown: ['浙江省', '杭州市'], city: '上海',
      'education.0.school': '浙江大学', 'education.0.degree': '硕士研究生', 'education.0.title': '硕士', 'education.0.major': '计算机技术',
      'education.0.college': '计算机科学与技术学院', 'education.0.period': ['2024-09', '2027-06'], 'education.0.statutory': '是',
      'education.0.gpa': '3.8/4.0', 'education.0.rank': '前 10%',
      'education.1.school': '南京大学', 'education.1.degree': '本科', 'education.1.title': '学士', 'education.1.major': '软件工程',
      'education.1.college': '软件学院', 'education.1.period': ['2020-09', '2024-06'], 'education.1.statutory': '是', 'education.1.gpa': '3.7/4.0',
      'education.1.rank': null,
      'intern.0.company': '示例科技（上海）有限公司', 'intern.0.title': '后端开发实习生', 'intern.0.dept': '基础架构部',
      'intern.0.start': '2025-06', 'intern.0.end': '2025-09', 'intern.0.current': false,
      'intern.0.content': SAMPLE_PROFILE.records.employment[0]!.description,
      'project.0.name': '分布式任务调度系统', 'project.0.role': '核心开发', 'project.0.period': ['2024-10', '2025-03'],
      'project.0.desc': SAMPLE_PROFILE.records.project[0]!.description,
      lang: '英语', exam: '大学英语六级', score: '560',
      cities: ['上海', '杭州'], days: '5天', months: '6个月', arrive: '2026-07-01', adjust: '是', salary: '面议',
      intro: SAMPLE_PROFILE.answers[0]!.a, hobby: '长跑、摄影',
      source: null, referral: null, emergencyName: null, emergencyPhone: null,
      resume: ['__RESUME__'], agree: false,
    },
  },
  {
    id: 'element',
    title: 'Element Plus 登记表（范围日期、搜索选择、级联、联想输入）',
    baseUrl: 'https://ats-check.invalid/element/apply',
    html: ELEMENT_HTML,
    expected: {
      name: '林知远', gender: '男', phone: '13800138000', email: 'zhiyuan.lin@example.com', birth: '2002-03',
      political: '共青团员', nation: '汉族', hometown: ['浙江', '杭州'], city: '上海',
      'education.0.school': '浙江大学', 'education.0.degree': '研究生', 'education.0.title': '硕士', 'education.0.major': '计算机技术',
      'education.0.period': ['2024-09', '2027-06'],
      'education.1.school': '南京大学', 'education.1.degree': '本科', 'education.1.title': '学士', 'education.1.major': '软件工程',
      'education.1.period': ['2020-09', '2024-06'],
      'intern.0.company': '示例科技（上海）有限公司', 'intern.0.title': '后端开发实习生', 'intern.0.start': '2025-06', 'intern.0.end': '2025-09',
      'intern.0.desc': SAMPLE_PROFILE.records.employment[0]!.description,
      english: 'CET-6', score: '560', cities: ['上海', '杭州'], arrive: '2026-07-01', months: '6个月', days: '5天', adjust: '接受',
      salary: '面议', intro: SAMPLE_PROFILE.answers[0]!.a,
      emergencyName: null, emergencyPhone: null, referrer: null, resume: ['__RESUME__'], agree: false,
    },
  },
  {
    id: 'native',
    title: '自建站报名表（表格排版、原生控件、年月两个下拉框、手写下拉框）',
    baseUrl: 'https://ats-check.invalid/native/apply',
    html: NATIVE_HTML,
    expected: {
      xm: '林知远', xb: '男', birthY: '2002', birthM: '3', sfz: null, tel: '13800138000', mail: 'zhiyuan.lin@example.com',
      zzmm: '共青团员', mz: '汉族', school: '浙江大学', xl: '硕士研究生', major: '计算机技术', mode: null, rx: '2024-09', by: '2027-06',
      wy: '大学英语六级', wycj: '560', sxdw: '示例科技（上海）有限公司', sxgw: '后端开发实习生', sxks: '2025-06', sxjs: '2025-09',
      sxnr: SAMPLE_PROFILE.records.employment[0]!.description, tj: '是', yx: '面议', dg: '2026-07-01', mz_days: '5',
      zwpj: SAMPLE_PROFILE.answers[0]!.a, jt_cw1: null, jt_xm1: null, jt_dw1: null, jt_dh1: null, cv: ['__RESUME__'], cn: false,
    },
  },
];

/** 交给外壳的那一份：不带预期（预期只在 core 里比） */
export type FormFixtureView = Omit<FormFixture, 'expected'>;

export interface FixtureCheckItem {
  field: string;
  ok: boolean;
  want: unknown;
  got: unknown;
}

const at = (obj: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);

const blank = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** 逐项比：`__RESUME__` 换成这一次传的文件名；顺序要紧的数组（日期起止、级联）照顺序比，多选不看顺序 */
export function compareFixture(fx: FormFixture, values: unknown, resumeName: string): FixtureCheckItem[] {
  const out: FixtureCheckItem[] = [];
  for (const [field, want0] of Object.entries(fx.expected)) {
    const want = Array.isArray(want0) ? want0.map((x) => (x === '__RESUME__' ? resumeName : x)) : want0;
    const got = at(values, field);
    let ok: boolean;
    if (want === null) ok = blank(got);
    else if (want === false) ok = got === false || got === null || got === undefined;
    else if (Array.isArray(want)) {
      const g = Array.isArray(got) ? got.map(String) : [];
      ok = field === 'cities' ? g.length === want.length && want.every((x) => g.includes(String(x))) : JSON.stringify(g) === JSON.stringify(want.map(String));
    } else ok = String(got ?? '') === String(want);
    out.push({ field, ok, want, got: got ?? null });
  }
  return out;
}
