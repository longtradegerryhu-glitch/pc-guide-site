/* 承诺兑现闸 · 注入自证（ORD-33 任务 1）
 *
 * 跑法：node E:/AI/pc-guide-site/tests/promises-inject.cjs
 * 退出码：任一条注入没被抓到 → exit 1
 *
 * 为什么必须有这个文件（新契约的三件套）：
 *   恒真测试 —— 干净副本必须全绿（闸不能自己红，否则没人信它）
 *   真阳性   —— 每条判据打坏后必须**是它自己**变红，而不是「有 FAIL 就算」
 *   误报测试 —— 报出型 / 边界写法（具名 IIFE、css/js 链接）不许被当成错
 *
 * 做法：把仓库复制到临时目录 → 注入一处 → 在临时目录里跑闸 → 断言指定判据 FAIL。
 * 不碰工作区一个字节。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const md5 = s => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);

const SRC = path.resolve(__dirname, '..');
/* 每次跑用独立目录：上一次的残留可能被占用（Windows EBUSY），复用同一个目录会让整轮直接红 */
const BASE = path.join(os.tmpdir(), 'pcguide-promises-inject-' + process.pid);

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name + (detail === undefined ? '' : ' → ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)))); }
  else { fail++; console.log('  FAIL ' + name + ' :: ' + JSON.stringify(detail)); }
};

const SKIP = new Set(['node_modules', '.git', '_test', 'wr-20261022-ord31.md']);

function copyRepo(dest) {
  try { fs.rmSync(dest, { recursive: true, force: true }); } catch (e) { /* 上一次的残留被占用就换个目录 */ }
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(SRC)) {
    if (SKIP.has(name)) continue;
    fs.cpSync(path.join(SRC, name), path.join(dest, name), { recursive: true });
  }
}

/* ===== ORD-38 新契约：每次注入都要打印「靶文件 / 改前值 / 改后值」 =====
 * 审计 ORD-36/37 的教训：注入如果没打到意图靶上（锚点命中在注释里、改的字段没被闸读取），
 * 闸照样 PASS —— 那不是「规则正确」，是空注入。
 * 所以这里强制：
 *   ① 锚点必须唯一（count === 1）
 *   ② 改前 / 改后字符串必须不同（否则就是空注入 → throw）
 *   ③ 每次注入都把「改前 → 改后」打出来，写反馈时能逐条复核
 *   ④ 注入后文件 md5 必须真的变了 */
function edit(root, file, from, to, tag) {
  const p = path.join(root, file);
  const s = fs.readFileSync(p, 'utf8');
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error('注入锚点不唯一：' + tag + ' count=' + n);
  if (from === to) throw new Error('空注入：' + tag + ' 改前改后字符串完全相同');
  const before = md5(s);
  const next = s.replace(from, to);
  fs.writeFileSync(p, next, 'utf8');
  const after = md5(fs.readFileSync(p, 'utf8'));
  if (before === after) throw new Error('空注入：' + tag + ' 写入后文件内容没变');
  const clip = x => String(x).replace(/\s+/g, ' ').slice(0, 90);
  console.log('        [注入 ' + tag + '] 靶: ' + file + ' | 改前: 「' + clip(from) + '」 | 改后: 「' + clip(to) + '」');
  console.log('        [注入 ' + tag + '] 文件指纹 ' + before + ' → ' + after + '（已变，非空注入）');
}

/* 非字符串替换类注入（搬家 / 批量删）也要打印靶与改前改后；改前改后相同 → 空注入 */
function report(tag, file, before, after) {
  if (before === after) throw new Error('空注入：' + tag + ' 改前改后相同');
  const clip = x => String(x).replace(/\s+/g, ' ').slice(0, 90);
  console.log('        [注入 ' + tag + '] 靶: ' + file + ' | 改前: 「' + clip(before) + '」 | 改后: 「' + clip(after) + '」');
}

function runGate(root) {
  const r = spawnSync(process.execPath, [path.join(root, 'tests', 'promises.cjs')], {
    cwd: root, encoding: 'utf8', timeout: 180000,
    env: Object.assign({}, process.env, {
      NODE_PATH: process.env.NODE_PATH || 'C:/Users/Lenovo/.workbuddy/binaries/node/workspace/node_modules'
    })
  });
  const out = (r.stdout || '') + (r.stderr || '');
  return { code: r.status, out };
}

function redIds(out) {
  const ids = [];
  const re = /^ {2}FAIL (P[0-9][a-z]?)[^:]*::/gm;
  let m;
  while ((m = re.exec(out))) ids.push(m[1]);
  return ids;
}
function passCount(out) {
  const m = out.match(/结果：PASS (\d+) \/ FAIL (\d+)/);
  return m ? { pass: +m[1], fail: +m[2] } : null;
}

/* 每个用例：名字 / 注入函数 / 期望变红的判据 */
const CASES = [
  {
    name: 'R0 [误报测试] 干净副本不做任何改动',
    mutate: () => { },
    expect: [],
    wantGreen: true
  },
  {
    name: 'I1 [真阳性] 把 4 个挂载点搬到 404.html（旧 P1 的洞）',
    mutate: (root) => {
      const plans = path.join(root, 'plans.html');
      let s = fs.readFileSync(plans, 'utf8');
      const grab = [];
      ['budgetInput', 'budgetChips', 'budgetUse', 'budgetResult'].forEach(id => {
        const re = new RegExp('<[^>]*id="' + id + '"[^>]*>(?:</[a-z]+>)?');
        const m = s.match(re);
        if (!m) throw new Error('找不到挂载点 ' + id);
        grab.push(m[0]);
        s = s.replace(re, '');
      });
      fs.writeFileSync(plans, s, 'utf8');
      report('move-plans', 'plans.html', grab.join(' | '), '(4 个挂载点已移出)');
      const e404 = path.join(root, '404.html');
      const before404 = fs.readFileSync(e404, 'utf8');
      const after404 = before404.replace('</body>', grab.join('\n') + '\n</body>');
      report('move-404', '404.html', '</body>', grab.join(' | ') + ' </body>');
      fs.writeFileSync(e404, after404, 'utf8');
    },
    expect: ['P1b', 'P1c']
  },
  {
    name: 'I2 [真阳性] 所有页面的可见正文里删掉「预算适配器」（meta 保留，旧判据正是被 meta 喂饱的）',
    mutate: (root) => {
      /* 只改 </head> 之后的部分：head 里的 meta description 与 og:description 保留原词。
         旧判据的 claimed 来自 8 页拼接的整串，meta 也算 → 删正文删不干净它照样绿。 */
      let changed = 0, files = 0;
      fs.readdirSync(root).filter(f => /\.html$/.test(f)).forEach(f => {
        const p = path.join(root, f);
        const s = fs.readFileSync(p, 'utf8');
        const i = s.indexOf('</head>');
        if (i < 0) return;
        const head = s.slice(0, i), body = s.slice(i);
        const next = head + body.replace(/预算适配器/g, '预算工具');
        if (next !== s) { changed += (body.match(/预算适配器/g) || []).length; files++; fs.writeFileSync(p, next, 'utf8'); }
      });
      report('body-claim', '*.html（</head> 之后正文）', '预算适配器', '预算工具');
      console.log('        [注入 body-claim] 命中 ' + files + ' 个页面共 ' + changed + ' 处（head 内 meta 保留原词）');
    },
    expect: ['P1a', 'P1b']
  },
  {
    name: 'I3 [真阳性] 删掉 #budgetResult 挂载点',
    mutate: (root) => {
      const p = path.join(root, 'plans.html');
      const s = fs.readFileSync(p, 'utf8');
      const m = s.match(/<[^>]*id="budgetResult"[^>]*>(?:<\/[a-z]+>)?/);
      if (!m) throw new Error('找不到 budgetResult');
      report('del-mount', 'plans.html', m[0], '(删除)');
      fs.writeFileSync(p, s.replace(m[0], ''), 'utf8');
    },
    expect: ['P1b', 'P1c']
  },
  {
    name: 'I4 [真阳性] 让 initBudgetTool 第一行就静默 return（挂上了但空转）',
    mutate: (root) => {
      edit(root, 'js/recommend.js',
        'var input = document.getElementById("budgetInput");',
        'if (true) return; var input = document.getElementById("budgetInput");',
        'silent-return');
    },
    expect: ['P1c', 'P1d']
  },
  {
    name: 'I5 [真阳性] 加一条 pretty URL 死链（/dead，无后缀）',
    mutate: (root) => {
      edit(root, 'index.html', '</body>', '<a href="/dead">x</a></body>', 'pretty');
    },
    expect: ['P2']
  },
  {
    name: 'I6 [真阳性] 加一条带查询参数的死链（dead.html?a=1）',
    mutate: (root) => {
      edit(root, 'index.html', '</body>', '<a href="dead.html?a=1">x</a></body>', 'query');
    },
    expect: ['P2']
  },
  {
    name: 'I7 [真阳性] 三个页面的导航里删掉「颜值外观」',
    mutate: (root) => {
      ['guide.html', 'faq.html', 'plans.html'].forEach(f => {
        const p = path.join(root, f);
        const s = fs.readFileSync(p, 'utf8');
        const out = s.replace(/\s*<a href="looks\.html" class="nav-link">颜值外观<\/a>/, '');
        if (out === s) throw new Error(f + ' 里没找到 looks 导航项');
        report('nav-looks', f, '<a href="looks.html" class="nav-link">颜值外观</a>', '(删除)');
        fs.writeFileSync(p, out, 'utf8');
      });
    },
    expect: ['P4']
  },
  {
    name: 'I8 [真阳性] 从所有其它页导航里删掉 looks.html（旧 P5 恒真处）',
    mutate: (root) => {
      let n = 0, files = 0;
      fs.readdirSync(root).filter(f => /\.html$/.test(f) && f !== 'looks.html').forEach(f => {
        const p = path.join(root, f);
        const s = fs.readFileSync(p, 'utf8');
        const out = s.replace(/<a href="\/?looks(\.html)?" class="nav-link[^"]*"[^>]*>颜值外观<\/a>/g, '');
        if (out !== s) { n += (s.match(/<a href="\/?looks(\.html)?" class="nav-link/g) || []).length; files++; fs.writeFileSync(p, out, 'utf8'); }
      });
      report('nav-all', '*.html（除 looks.html）', 'looks.html 导航项', '(删除)');
      console.log('        [注入 nav-all] 命中 ' + files + ' 个页面共 ' + n + ' 处');
    },
    expect: ['P5b']
  },
  {
    name: 'I9 [真阳性] 加一个声明了但从未调用的函数（非 init 前缀）',
    mutate: (root) => {
      edit(root, 'js/recommend.js', 'function initAccessories()', 'function renderPlanZombie() { return 1; }\n  function initAccessories()', 'zombie');
    },
    expect: ['P6']
  },
  {
    name: 'I10 [真阳性] 承诺的标识符只剩声明、没有调用（initTopList 调用点删掉）',
    mutate: (root) => {
      const p = path.join(root, 'js/recommend.js');
      const s = fs.readFileSync(p, 'utf8');
      const out = s.replace(/initTopList\(\);/g, '');
      if (out === s) throw new Error('没找到 initTopList() 调用');
      report('del-initTopList', 'js/recommend.js', 'initTopList();', '(调用点删除)');
      fs.writeFileSync(p, out, 'utf8');
    },
    expect: ['P3']
  },
  {
    name: 'I11 [真阳性] 方案卡不再拼 id="plan-…"（只留清单不渲染）',
    mutate: (root) => {
      edit(root, 'js/recommend.js', 'id="plan-\' + esc(pl.id) + \'"', 'id="planx-\' + esc(pl.id) + \'"', 'anchor');
    },
    expect: ['P2b']
  }
];

console.log('== 承诺闸 · 注入自证 ==');
console.log('临时基准目录：' + BASE + '\n');

for (const c of CASES) {
  const root = path.join(BASE, 'repo');
  try {
    copyRepo(root);
    c.mutate(root);
  } catch (e) {
    ok(c.name, false, '注入失败：' + e.message);
    continue;
  }
  const { code, out } = runGate(root);
  const red = redIds(out);
  const pc = passCount(out);

  if (c.wantGreen) {
    ok(c.name, code === 0 && pc && pc.fail === 0,
      pc ? 'PASS ' + pc.pass + ' / FAIL ' + pc.fail + '（exit ' + code + '）' : '闸没跑起来');
    continue;
  }
  const missing = c.expect.filter(id => red.indexOf(id) < 0);
  ok(c.name,
    code === 1 && missing.length === 0,
    {
      期望变红: c.expect,
      实际变红: red,
      缺的: missing,
      exit: code,
      汇总: pc
    });
}

console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
if (pass + fail !== CASES.length) console.log('（用例数与执行数不符，说明有注入被跳过）');
process.exit(fail > 0 ? 1 : 0);
