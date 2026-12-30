/* 承诺兑现闸 —— 站上说的每一句功能承诺，都必须真的存在
 *
 * 跑法：node E:/AI/pc-guide-site/tests/promises.cjs
 * 退出码：任一条未兑现 → exit 1
 *
 * 为什么有这个文件（历史）：
 *   2026-10-27 总控自评发现 —— 「预算适配器」被 7 处文案宣传，
 *   而 initBudgetTool() 的完整可用代码就在 js/recommend.js，
 *   只差 4 个 DOM 挂载点（#budgetInput / #budgetChips / #budgetUse / #budgetResult），
 *   这 4 个 id 在 7 个 HTML 里 grep 零命中 —— 功能代码写了，从未挂载。
 *
 * 为什么这一版要重写（ORD-33 任务 1）：
 *   审计 ORD-32 用 5 段注入证明，上一版的 6 个 PASS 里 4 个判据有洞：
 *     ① P1 挂载点不绑定页面：htmlText 是 8 个页面拼接的整串，
 *        把 4 个挂载点搬到 404.html 也算「存在」（总控已实测坐实）。
 *     ② P1 的 claimed === 0 是逃生门：把文案删干净，闸就绿。
 *     ③ P1 只查 function initBudgetTool 存在，内部 if(!input) return 静默空转也算过。
 *     ④ P5 恒真：在 looks.html 自己源码里找 nav —— 导航全站统一，当然找得到。
 *     ⑤ P3 查的是「字符串出现过」，文件名/变量名/注释都算，不证明被调用。
 *     ⑥ P6 只认 init* 前缀 + 只认 function 声明，漏 const f = () => 与死变量。
 *     ⑦ P2 的 inJs 逃生门：只要有字面量就算锚点可达，不证明渲染时真加了 id。
 *     ⑧ P4 的导航词表写死 6 项，实现是 7 项 —— 「导航少一项」它永远抓不到。
 *   **一个恒真的闸比没有闸更危险：它让人以为有人在看着。**
 *
 * 判据设计原则（三件套）：每条都要能被「恒真测试 / 误报测试 / 真阳性测试」验。
 * 逐条注入脚本见 tests/promises-inject.cjs。
 *
 * 归属：总控 + 审计改，执行者只读（同 user-tasks.cjs 的纪律）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PAGES = ['index.html', 'guide.html', 'accessories.html', 'plans.html', 'smart.html', 'faq.html', 'looks.html', '404.html'];
const JS_FILES = ['js/recommend.js', 'js/main.js', 'js/data.js', 'js/ai.js', 'js/models.js', 'js/dup-core.js'];

let pass = 0, fail = 0;
const fails = [];
const chk = (name, cond, actual) => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; fails.push(name); console.log(`  FAIL ${name} :: ${JSON.stringify(actual)}`); }
};

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pages = PAGES.filter(f => fs.existsSync(path.join(ROOT, f))).map(f => ({ f, s: read(f) }));
const jsFiles = JS_FILES.filter(f => fs.existsSync(path.join(ROOT, f))).map(f => ({ f, s: read(f) }));

/* ---------- 文本工具 ---------- */

/* 可见正文：剥 script / style / 注释 / head 里的 meta·link·title，再去标签。
   为什么必须剥：<meta name="description"> 里也写着「预算适配器」，
   把 meta 算作「页面上说了」= 用户根本看不到的文案在替功能背书。 */
function visibleText(s) {
  return s
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(meta|link|title|noscript)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 注释与字符串都剥掉再数引用次数。
   坑（审计踩过）：不剥注释时，注释里提一句函数名会被算成「被调用」——
   尺子 S5 与旧 P6 都踩过同一个坑，闸会先抓到自己。 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n\r]*/g, '$1 ');
}
function stripAll(s) {
  let out = stripComments(s);
  out = out.replace(/`(?:[^`\\]|\\.)*`/g, '``');
  out = out.replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  out = out.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  return out;
}

/* 导航项：从 index.html 的 nav 块解析出来，不写死词表。
   旧版写死 6 项而实现是 7 项，于是「导航少一项」永远抓不到。 */
function navLabels(s) {
  const m = s.match(/<nav class="nav-links"[^>]*>([\s\S]*?)<\/nav>/);
  if (!m) return [];
  const out = [];
  const re = />([^<>]+)<\/a>/g;
  let x;
  while ((x = re.exec(m[1]))) {
    const t = x[1].replace(/&nbsp;/g, ' ').trim();
    if (t) out.push(t);
  }
  return out;
}
function navBlock(s) {
  const m = s.match(/<nav class="nav-links"[^>]*>([\s\S]*?)<\/nav>/);
  return m ? m[1] : '';
}
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* ---------- 0. 导航基准 ---------- */

const indexPage = pages.find(p => p.f === 'index.html');
const NAV = navLabels(indexPage.s);
const visible = {};
pages.forEach(p => { visible[p.f] = visibleText(p.s); });

console.log('== 承诺兑现闸：页面上说的功能，代码里必须真的存在 ==');
console.log('   导航基准（从 index.html 解析）：' + NAV.join(' / '));

/* ---------- 1. 预算适配器：文案可见 / 挂载同页 / 真跑一次 ---------- */

const BUDGET_MOUNTS = ['budgetInput', 'budgetChips', 'budgetUse', 'budgetResult'];
const budgetPages = pages.filter(p => /预算[^，。、）\s]{0,6}适配器/.test(visible[p.f]));

chk('P1a「预算适配器」出现在 >=1 个页面的可见正文里（剥掉注释与 meta）',
  budgetPages.length > 0,
  { 命中的页面: budgetPages.map(p => p.f), 说明: '文案只出现在 meta/注释里不算' });

/* 挂载点必须落在「预算适配器」自己的区块里（#budget），不是「某一页里出现过」。
   为什么加这一条：审计把 4 个挂载点搬进 404.html，旧判据照样 PASS 6/0 ——
   因为 htmlText 是 8 个页面拼成的整串。只要求「同一页」也不够：
   404.html 的正文里同样写着「预算适配器」，于是「同页」也成立。
   真正的结构要求是：这 4 个挂载点是 #budget 区块的一部分。 */
function mountsInsideBudgetSection(s) {
  const at = s.indexOf('id="budget"');
  if (at < 0) return false;
  const end = Math.min(...['</section>', '</main>']
    .map(t => s.indexOf(t, at)).filter(i => i > -1).concat([s.length]));
  const scope = s.slice(at, end);
  return BUDGET_MOUNTS.every(id => scope.indexOf('id="' + id + '"') > -1);
}
const mountPages = pages.filter(p => mountsInsideBudgetSection(p.s));
chk('P1b 4 个挂载点都在同一个页面内，且该页就是 P1a 命中的页面',
  mountPages.length > 0 && budgetPages.some(p => mountPages.some(m => m.f === p.f)),
  {
    完整挂载的页面: mountPages.map(p => p.f),
    文案页面: budgetPages.map(p => p.f),
    说明: '旧判据把 8 个页面拼成一串查 id，搬到 404.html 也算过'
  });

/* jsdom 真跑：填 5000 必须出结果、填超上限不许崩。
   这是本闸的核心 —— 它抓的正是「挂上了但内部 if (!input) return 静默空转」。 */
function loadPlans() {
  const { JSDOM } = require('jsdom');
  return JSDOM.fromFile(path.join(ROOT, 'plans.html'), {
    runScripts: 'dangerously',
    resources: 'usable',
    beforeParse(w) {
      w.scrollIntoView = () => { };
      w.matchMedia = () => ({
        matches: false, addListener() { }, removeListener() { },
        addEventListener() { }, removeEventListener() { }
      });
    }
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  let budgetOk = false, budgetEdgeOk = false, anchorOk = false;
  let budgetDetail = {}, edgeDetail = {}, anchorDetail = {};
  const target = mountPages[0] ? mountPages[0].f : 'plans.html';
  try {
    const dom = await loadPlans();
    await sleep(3500);
    const D = dom.window.document;
    const W = dom.window;
    const input = D.getElementById('budgetInput');
    const result = D.getElementById('budgetResult');

    if (!input || !result) {
      budgetDetail = { 缺元素: !input ? 'budgetInput' : 'budgetResult' };
      edgeDetail = budgetDetail;
    } else {
      /* ① 填 5000 */
      input.value = '5000';
      input.dispatchEvent(new W.Event('input', { bubbles: true }));
      await sleep(300);
      const t1 = (result.textContent || '').replace(/\s+/g, ' ').trim();
      budgetOk = t1.length > 200 && /合计/.test(t1);
      budgetDetail = { 结果字数: t1.length, 含合计: /合计/.test(t1), 片段: t1.slice(0, 60) };

      /* ② 填 999999（超上限）：不许空白、不许 NaN/undefined */
      input.value = '999999';
      input.dispatchEvent(new W.Event('input', { bubbles: true }));
      await sleep(300);
      const t2 = (result.textContent || '').replace(/\s+/g, ' ').trim();
      budgetEdgeOk = t2.length > 0 &&
        !/undefined|NaN|\[object/.test(t2) &&
        (/暂无匹配方案/.test(t2) || /合计/.test(t2));
      edgeDetail = { 结果字数: t2.length, 有脏输出: /undefined|NaN|\[object/.test(t2), 片段: t2.slice(0, 60) };
    }

    /* ③ 深链锚点必须真渲染出来（不是「代码里有这个字面量」） */
    const ids = ['plan-t3000', 'plan-t6000', 'plan-t12000'];
    const missing = ids.filter(id => !D.getElementById(id));
    anchorOk = missing.length === 0;
    anchorDetail = { 缺的锚点: missing, 渲染出的方案卡: D.querySelectorAll('.plan-card').length };
    dom.window.close();
  } catch (e) {
    budgetDetail = { 加载失败: String(e.message || e).slice(0, 120) };
    edgeDetail = budgetDetail;
    anchorDetail = budgetDetail;
  }

  chk('P1c jsdom 打开 ' + target + ' → 填 5000 → #budgetResult 有 >200 字且含「合计」', budgetOk, budgetDetail);
  chk('P1d 同一页面填 999999（超预算上限）→ 不崩、不空白、不含 undefined/NaN', budgetEdgeOk, edgeDetail);
  chk('P2b 深链锚点真渲染：#plan-t3000 / t6000 / t12000 在 DOM 里都能取到', anchorOk, anchorDetail);

  /* ---------- 2. 站内链接与锚点 ---------- */

  {
    const dead = [];
    const seen = new Set();
    const hrefRe = /\bhref="([^"]+)"/g;
    for (const p of pages) {
      let m;
      while ((m = hrefRe.exec(p.s))) {
        const raw = m[1];
        if (/^(https?:)?\/\//.test(raw) || /^(mailto:|javascript:|tel:|data:)/i.test(raw)) continue;
        if (raw === '#') continue;
        /* 只查「页面」链接。css/js/图片/json 不是导航目标，把它们当死链会天天误报
           （第一次跑就抓到自己：<link rel="stylesheet" href="css/styles.css?v=…">）。
           规则：有扩展名的必须是 .html/.htm；没有扩展名的按 pretty URL 处理。 */
        const barePath = raw.split('#')[0].split('?')[0];
        if (/\.[A-Za-z0-9]{1,6}$/.test(barePath) && !/\.html?$/i.test(barePath)) continue;
        /* 拆出路径与锚点；查询参数不参与文件存在性判断，但**不能因此跳过整条链接**
           （旧判据 linkRe 强制 .html 结尾且排除 ?，于是 /dead 与 dead.html?a=1 两类全漏） */
        const [pathPart, hashPart] = raw.split('#');
        const [filePart] = pathPart.split('?');
        const key = p.f + ' → ' + raw;
        if (seen.has(key)) continue;
        seen.add(key);
        if (filePart === '') continue;              /* 纯锚点，同页 */
        let targetFile = filePart.replace(/^\//, '');
        if (!targetFile) targetFile = 'index.html';
        if (!/\.html?$/.test(targetFile)) targetFile = targetFile.replace(/\/$/, '') + '.html';
        if (!fs.existsSync(path.join(ROOT, targetFile))) {
          dead.push(key + '（目标文件不存在：' + targetFile + '）');
          continue;
        }
        const anchor = hashPart || '';
        if (!anchor) continue;
        /* 静态 id 能查到就过；plan-* 是渲染时拼的，交给 P2b 真渲染证明。
           其余动态锚点一律要求静态存在 —— 旧判据的 inJs 逃生门已删除。 */
        if (/^plan-/.test(anchor)) continue;
        const ts = read(targetFile);
        if (ts.indexOf('id="' + anchor + '"') < 0) dead.push(key + '（锚点不存在：#' + anchor + '）');
      }
    }
    chk('P2 站内链接全部可达（含 pretty URL /xxx 与 xxx.html?a=1 两类）', dead.length === 0, { 死链: dead.slice(0, 8) });
  }

  /* ---------- 3. 每个承诺都要被真的调用过（不是字符串出现过） ---------- */

  {
    const JS_CLEAN = stripAll(jsFiles.map(x => x.s).join('\n'));
    const PROMISES = [
      { label: '智能推荐', fn: 'initSmart' },
      { label: '预算适配器', fn: 'initBudgetTool' },
      { label: '性价比 TOP 榜单', fn: 'initTopList' },
      { label: '搭配计划', fn: 'initPlans' },
      { label: '颜值外观', fn: 'initLooks' },
      { label: '配件与榜单', fn: 'initAccessories' },
      { label: '智能问卷', fn: 'initQuiz' },
      { label: 'AI 问答', fn: 'buildPanel' },
      { label: '使用指南硬件品类节', html: 'GEN:hardware:start' },
      { label: '常见问题', html: 'faq-item' }
    ];
    const bad = [];
    for (const it of PROMISES) {
      if (it.fn) {
        /* 引用次数 >= 2 = 定义 1 次 + 至少被调用 1 次。
           只查「出现过」会把注释、变量名、文件名都算成实现标记。 */
        const refs = (JS_CLEAN.match(new RegExp('\\b' + escapeRe(it.fn) + '\\b', 'g')) || []).length;
        if (refs < 2) bad.push(it.label + '（' + it.fn + ' 引用 ' + refs + ' 次）');
      } else {
        const hit = pages.some(p => p.s.indexOf(it.html) > -1);
        if (!hit) bad.push(it.label + '（页面里没有 ' + it.html + ' 标记）');
      }
    }
    chk('P3 每个对外承诺的标识符都被真的调用（引用 >= 2 次，注释与字符串已剥）', bad.length === 0,
      { 未兑现: bad, 承诺表条数: PROMISES.length });

    /* 反向断言：首页宣称的功能数不能超过承诺表 —— 否则新增宣传文案时闸不会提醒 */
    const FEATURE_WORDS = ['智能推荐', '预算适配器', '配置单', '配件库', '型号库', 'TOP 榜',
      '颜值外观', 'AI 问答', '使用指南', '常见问题', '性价比'];
    const claimedWords = FEATURE_WORDS.filter(w => visible['index.html'].indexOf(w) > -1);
    chk('P7 首页宣称的功能项数 <= 承诺表条数（新增宣传文案必须同步进承诺表）',
      claimedWords.length <= PROMISES.length,
      { 首页宣称: claimedWords.length, 承诺表: PROMISES.length, 词: claimedWords });
  }

  /* ---------- 4. 导航：从 index.html 解析，不写死 ---------- */

  {
    const bad = [];
    for (const p of pages) {
      const nb = navBlock(p.s);
      if (!nb) { bad.push(p.f + '（没有 nav-links 块）'); continue; }
      const miss = NAV.filter(n => !(new RegExp('>\\s*' + escapeRe(n) + '\\s*</a>')).test(nb));
      if (miss.length) bad.push(p.f + ' 缺 ' + miss.join('、'));
    }
    chk('P4 导航 ' + NAV.length + ' 项（含「颜值外观」）在所有页面都存在', bad.length === 0, { 异常页面: bad });
  }

  /* ---------- 5. 有独立内容的页面必须可发现 ---------- */

  {
    /* 导航目标页：从 index.html 的 nav 里解析出 href 对应的页面。
       只按「可见正文 > 800 字」判「有独立内容」会漏掉 looks（657 字）
       与 smart（523 字）—— 它们正文短，但都是导航里的一等入口。
       两个集合取并集：正文长的 + 导航里列了的。 */
    const navHrefs = [];
    {
      const nb = navBlock(indexPage.s);
      const re = /href="([^"#?]+)"/g;
      let m;
      while ((m = re.exec(nb))) {
        let t = m[1].replace(/^\.?\//, '');
        if (!/\.html?$/.test(t)) t = t.replace(/\/$/, '') + '.html';
        if (t) navHrefs.push(t);
      }
    }
    const contentSet = new Set(pages.filter(p => visible[p.f].length > 800).map(p => p.f));
    navHrefs.forEach(h => { if (pages.some(p => p.f === h)) contentSet.add(h); });
    const content = pages.filter(p => contentSet.has(p.f));
    const names = content.map(p => p.f);
    const noInbound = [];
    for (const p of content) {
      const base = p.f.replace(/\.html$/, '');
      const others = pages.filter(x => x.f !== p.f);
      const inbound = others.filter(x =>
        new RegExp('href="(\\./)?' + escapeRe(p.f) + '"|href="(\\./)?' + escapeRe(base) + '"|href="/' + escapeRe(base) + '"').test(x.s));
      if (!inbound.length) noInbound.push(p.f);
    }
    chk('P5a 每个有独立内容的页面（可见正文 > 800 字）至少有一个来自其它页的入站链接',
      noInbound.length === 0,
      { 内容页: names, 无人链接: noInbound });

    /* 导航覆盖：每个页面（404 错误页除外）都必须出现在**其它所有页**的导航块里。
       为什么从「其它页」取：旧 P5 在 looks.html 自己的源码里找 nav —— 导航全站统一，
       当然找得到，于是它恒真。为什么要求「所有其它页」而不是 80%：
       导航是同一个组件，少一页就是漏改，没有「八成算过」的道理。
       为什么覆盖范围不再只按正文长度：looks(657 字) 与 smart(523 字) 正文短，
       但都是一等入口；只按 800 字筛会把它们排除在检查之外（这条正好是审计的注入点）。 */
    const notInNav = [];
    pages.filter(p => p.f !== '404.html').forEach(p => {
      const others = pages.filter(x => x.f !== p.f);
      const missed = others.filter(x => {
        const nb = navBlock(x.s);
        if (p.f === 'index.html') return !/href="index\.html"|href="\/"/.test(nb);
        const base = p.f.replace(/\.html$/, '');
        return !new RegExp('href="(\./)?' + escapeRe(p.f) + '"|href="/' + escapeRe(base) + '"').test(nb);
      });
      if (missed.length) notInNav.push(p.f + ' 不在 ' + missed.map(x => x.f).join('、') + ' 的导航里');
    });
    chk('P5b 每个页面（404 除外）都出现在其它所有页的导航块里（从其它页取，不从自己页取）',
      notInNav.length === 0, { 覆盖不足: notInNav });
  }

  /* ---------- 6. 死代码：所有函数声明都要被调用 ---------- */

  {
    const decls = [];
    jsFiles.forEach(x => {
      const c = stripAll(x.s);
      let m;
      const patterns = [
        [/function\s+([A-Za-z_$][\w$]*)\s*\(/g, 'function'],
        [/(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*function\b/g, 'var=fn'],
        [/(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*\([^)]*\)\s*=>/g, 'arrow'],
        [/window\.([A-Za-z_$][\w$]*)\s*=\s*function\b/g, 'window']
      ];
      patterns.forEach(([re, kind]) => {
        while ((m = re.exec(c))) decls.push({ name: m[1], kind, file: x.f, at: m.index });
      });
    });
    const ALL = stripAll(jsFiles.map(x => x.s).join('\n'));
    const dead = [];
    const seen = new Set();
    decls.forEach(d => {
      if (seen.has(d.name)) return;
      seen.add(d.name);
      /* 具名函数表达式被立即调用（(function fromUrl(){…})()）不是死代码 ——
         名字只是给调用栈看的。不排除这个写法，闸第一次跑就会误报。 */
      const before = ALL.slice(Math.max(0, d.at - 30), d.at);
      if (d.kind === 'function' && /\(\s*$/.test(before)) return;
      const refs = (ALL.match(new RegExp('\\b' + escapeRe(d.name) + '\\b', 'g')) || []).length;
      if (refs <= 1) dead.push(d.name + '（' + d.kind + ' @ ' + d.file + '）');
    });
    chk('P6 没有「声明了但从未被调用」的函数（扫全部声明，含 const f=()=> 与 window.f）',
      dead.length === 0, { 声明总数: seen.size, 死函数: dead });
  }

  console.log(`\n结果：PASS ${pass} / FAIL ${fail}`);
  console.log('（本闸管「说到的做到了吗」—— 承诺兑现；与 user-tasks.cjs 的「用起来对吗」互补）');
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(e => { console.error('闸自身异常：' + (e && e.stack || e)); process.exit(2); });
