#!/usr/bin/env node
/* 价格质量闸 —— 全站唯一没有闸的数据维度
 *
 * 用法：
 *   node tests/price-audit.cjs                 正常跑
 *   node tests/price-audit.cjs --data <f>      换一份 models-data 跑（注入自证用）
 *   node tests/price-audit.cjs --baseline <f>  换一份基线跑
 *   node tests/price-audit.cjs --write-baseline 重写 tools/price-baseline.json
 *   node tests/price-audit.cjs --json           机器可读输出
 *
 * 退出码：有硬 FAIL → 1；只有「报出项」→ 0。
 *
 * 判据分三类：
 *   硬 FAIL   拦得住才算闸（P1 P2 P3 P3-重叠 P4 P7 P9）
 *   报清单    结构性数据债，本批不修，但每次运行都要看得见（P5 P6 P8 + 若干子项）
 *   棘轮      存量问题写进基线豁免，新增/改动一律 FAIL（P3 P4 P9）
 *   注：P5（价格×rating 极差>2）因数域只有 3/4/5 而恒真不可达（ORD-38 第五节②），
 *       已从硬判据降级为报出项 —— 恒真判据不许留在文件里冒充闸。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

/* ---------------- 参数 ---------------- */
const argv = process.argv.slice(2);
function argOf(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}
const DATA_FILE = argOf('--data') || path.join(ROOT, 'js/models-data.js');
const BASELINE_FILE = argOf('--baseline') || path.join(ROOT, 'tools/price-baseline.json');
const WRITE_BASELINE = argv.includes('--write-baseline');
const AS_JSON = argv.includes('--json');

/* ---------------- 载入数据 ---------------- */
function load() {
  const ctx = { window: {} };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(DATA_FILE, 'utf8'), ctx, { filename: DATA_FILE });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/dup-core.js'), 'utf8'), ctx, { filename: 'js/dup-core.js' });
  return { models: ctx.window.PC_MODELS || {}, dup: ctx.PCDup };
}
const { models, dup } = load();
if (!dup || !dup.mergeList) {
  console.error('FATAL 读不到 PCDup —— js/dup-core.js 没加载成功，闸不能假装通过');
  process.exit(2);
}

/* ---------------- 收集 ---------------- */
const cats = Object.keys(models);
const rows = [];   // { catId, it }
cats.forEach(c => (models[c] || []).forEach(it => rows.push({ catId: c, it })));
const total = rows.length;

const fails = [];        // 硬 FAIL
const notes = [];        // 报出项（不 FAIL）
const sections = [];     // 报出清单正文
function fail(id, msg, detail) { fails.push({ id, msg, detail: detail || null }); }
function note(id, msg, detail) { notes.push({ id, msg, detail: detail || null }); }

const has = (x) => x !== undefined && x !== null && x !== '';
const isPosNum = (x) => typeof x === 'number' && isFinite(x) && x > 0;

/* ---------------- 基线 ---------------- */
let baseline = { knownIds: [], legacyConflicts: {} };
if (fs.existsSync(BASELINE_FILE)) {
  baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
}
const knownIds = new Set(baseline.knownIds || []);
const legacy = baseline.legacyConflicts || {};

function conflictKey(catId, it) {
  return catId + '|' + dup.norm(it.brand) + '|' + dup.norm(it.model);
}

/* =========================================================
 * P1 上下限完整性
 * 拦什么：price 不是 [lo,hi] / 非正数 / lo>hi —— 一条就能毁掉分档与排序
 * ======================================================= */
const p1 = [];
rows.forEach(({ catId, it }) => {
  const p = it.price;
  if (!Array.isArray(p) || p.length !== 2) return; // P7 管格式
  if (!isPosNum(p[0]) || !isPosNum(p[1])) return;  // P7 管类型
  if (p[0] > p[1]) p1.push(catId + ' / ' + it.name + ' = [' + p[0] + ',' + p[1] + ']');
});
p1.forEach(x => fail('P1', '下限大于上限：' + x));
sections.push(['P1 上下限完整性', total + ' 条中违反 ' + p1.length + ' 条']);

/* =========================================================
 * P2 区间宽度上限（ratio = (hi-lo)/lo > 1.5）
 * 豁免：priceWide === true 且 priceNote 非空
 * 拦什么：「没查价」被写成一个大区间
 * ======================================================= */
const WIDE_MAX = 1.5;
const p2bad = [], p2wide = [], p2noNote = [];
rows.forEach(({ catId, it }) => {
  const p = it.price;
  if (!Array.isArray(p) || p.length !== 2 || !isPosNum(p[0]) || !isPosNum(p[1])) return;
  if (p[0] > p[1]) return;
  const ratio = (p[1] - p[0]) / p[0];
  if (ratio <= WIDE_MAX) return;
  const line = catId + ' / ' + it.name + ' ¥' + p[0] + '-' + p[1] + ' 宽 ' + ratio.toFixed(2) + 'x';
  if (it.priceWide === true) {
    if (has(it.priceNote)) p2wide.push(line + '（priceWide 豁免：' + it.priceNote + '）');
    else p2noNote.push(line);
  } else p2bad.push(line);
});
p2bad.forEach(x => fail('P2', '区间宽度超过 1.5x 且无 priceWide 豁免：' + x));
p2noNote.forEach(x => fail('P2', '标了 priceWide 但缺 priceNote（宽区间必须有理由）：' + x));
sections.push(['P2 区间宽度上限 1.5x', '硬违反 ' + p2bad.length + ' 条 · 带理由豁免 ' + p2wide.length + ' 条 · 标了宽区间却没写理由 ' + p2noNote.length + ' 条']);
p2wide.forEach(x => note('P2-豁免', x));

/* =========================================================
 * P3 同型号跨条目价格冲突
 * 判据：同一 (品类, brand, model) 的多条记录，价格区间**不得互斥**
 *       —— 互斥意味着两条记录卖的不是同一个东西，或其中一条没核价。
 *       端点相接（[599,699] 与 [699,799]）按 dup-core 口径算不重叠 = 冲突。
 * 棘轮：存量 17 组写进基线豁免并逐次打印；新增或区间被改动 → 硬 FAIL
 * ======================================================= */
const groups = dup.scanGroups(models);
const p3 = [];
groups.forEach(g => {
  const ranges = g.list.map(x => [x.price[0], x.price[1]]);
  let dispute = false;
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      if (!dup.overlaps(ranges[i], ranges[j])) dispute = true;
    }
  }
  if (!dispute) return;
  const key = conflictKey(g.catId, g.list[0]);
  const sig = JSON.stringify(ranges.slice().sort((a, b) => a[0] - b[0]));
  const base = legacy[key];
  if (base && base.sig === sig) {
    p3.push({ key: key, name: g.catId + ' / ' + g.brand + ' ' + g.model, ranges: ranges, exempt: true });
  } else {
    p3.push({ key: key, name: g.catId + ' / ' + g.brand + ' ' + g.model, ranges: ranges, exempt: false, base: base ? base.sig : null });
    fail('P3', '同型号两条记录价格互斥（新增/被改动）：' + g.catId + ' / ' + g.brand + ' ' + g.model + ' ' + JSON.stringify(ranges));
  }
});
const p3exempt = p3.filter(x => x.exempt);
sections.push(['P3 同型号价格冲突（互斥）', '存量豁免 ' + p3exempt.length + ' 组 · 新增/改动 ' + (p3.length - p3exempt.length) + ' 组']);
p3exempt.forEach(x => note('P3-存量', x.name + ' ' + JSON.stringify(x.ranges)));

/* =========================================================
 * P3b 重复组「价格重叠但不同」清单（ORD-38 第五节①）
 * 判据：同 (品类, brand, model) 的重复组里，价格区间有重叠但不完全相等。
 *   存量：只报不卡（合并取并集，并集仍覆盖着其中至少一条真实报价）
 *   新增：组里只要有一条 id 不在基线 knownIds 里 → 硬 FAIL
 *         （拓库进来的新条目不许产生价格重叠）
 * ======================================================= */
const p3over = [], p3overNew = [];
groups.forEach(g => {
  if (g.list.length < 2) return;
  const ranges = g.list.map(x => [x.price[0], x.price[1]]);
  const allSame = ranges.every(r => r[0] === ranges[0][0] && r[1] === ranges[0][1]);
  if (allSame) return;
  let anyOverlap = false;
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      if (dup.overlaps(ranges[i], ranges[j])) anyOverlap = true;
    }
  }
  if (!anyOverlap) return;
  const newOnes = g.list.filter(x => !knownIds.has(x.id));
  const line = g.catId + ' / ' + g.brand + ' ' + g.model + ' ' + JSON.stringify(ranges) + ' ids=' + g.list.map(x => x.id).join(',');
  p3over.push(line);
  if (newOnes.length) {
    p3overNew.push(line + '｜涉及新增：' + newOnes.map(x => x.id).join(','));
    fail('P3-重叠', '新增条目与同型号记录价格重叠但不相等：' + line);
  }
});
sections.push(['P3b 重复组「价格重叠但不同」', '存量 ' + p3over.length + ' 组（只报不卡）· 涉及新增条目 ' + p3overNew.length + ' 组（硬 FAIL）']);
p3over.forEach(x => note('P3-重叠但不同', x));

/* =========================================================
 * P4 重复条目合并失真
 * 判据：dup-core 合并取并集，并集宽度 / 组内最宽单条 > 1.5 → 合并出来的区间
 *       已经不代表任何一个真实报价，用户看到的是「虚胖价」。
 * 棘轮：同 P3，按组指纹豁免。
 * ======================================================= */
const p4 = [];
groups.forEach(g => {
  if (g.list.length < 2) return;
  const ranges = g.list.map(x => [x.price[0], x.price[1]]);
  const lo = Math.min.apply(null, ranges.map(r => r[0]));
  const hi = Math.max.apply(null, ranges.map(r => r[1]));
  const maxW = Math.max.apply(null, ranges.map(r => r[1] - r[0]));
  const ratio = (hi - lo) / Math.max(1, maxW);
  if (ratio <= 1.5) return;
  const key = conflictKey(g.catId, g.list[0]);
  const sig = JSON.stringify(ranges.slice().sort((a, b) => a[0] - b[0]));
  const base = legacy[key];
  const exempt = !!(base && base.sig === sig);
  p4.push({ name: g.catId + ' / ' + g.brand + ' ' + g.model, ratio: ratio, ranges: ranges, exempt: exempt });
  if (!exempt) {
    fail('P4', '重复组合并后虚胖 ' + ratio.toFixed(2) + 'x：' + g.catId + ' / ' + g.brand + ' ' + g.model + ' ' + JSON.stringify(ranges));
  }
});
const p4exempt = p4.filter(x => x.exempt);
sections.push(['P4 重复组合并失真（并集/最宽单条 > 1.5）', '存量豁免 ' + p4exempt.length + ' 组 · 新增/改动 ' + (p4.length - p4exempt.length) + ' 组']);
p4exempt.forEach(x => note('P4-存量', x.name + ' ' + x.ratio.toFixed(2) + 'x ' + JSON.stringify(x.ranges)));

/* 同型号两条价格是否完全一致 —— 只统计，不判（dedup 取并集，不挑价） */
let dupSame = 0;
groups.forEach(g => {
  const r = g.list.map(x => x.price.join(','));
  if (r.every(v => v === r[0])) dupSame++;
});
sections.push(['P4-统计 重复组价格完全一致', dupSame + ' / ' + groups.length + ' 组（合并取并集，不要求一致；不一致的 43 组靠 P3/P4 的棘轮管）']);

/* =========================================================
 * P5 价格与 rating 自洽 ——【报出项，不是硬闸】（ORD-38 第五节②）
 * 原判据：品类内按下限分 4 档，同档 rating 极差 > 2 → FAIL
 * 现状：rating 只有 3/4/5，极差上界就是 2 → 原判据**永不可达**（恒真）。
 *       恒真判据留在硬判据里是「冒充闸」：它永远绿，什么错都拦不住。
 *       按 ORD-38 降级为报出项：极差 > 2（说明值域已扩）与极差 == 2 都进清单。
 *       恢复硬闸的前提：rating 改成 1-5 以上多档（重分级那批）。
 * ======================================================= */
const p5bad = [], p5rep = [], p5hist = {};
cats.forEach(c => {
  const a = (models[c] || []).filter(x => Array.isArray(x.price) && isPosNum(x.price[0]))
    .slice().sort((x, y) => x.price[0] - y.price[0]);
  if (a.length < 8) return;
  for (let k = 0; k < 4; k++) {
    const seg = a.slice(Math.floor(a.length * k / 4), Math.floor(a.length * (k + 1) / 4));
    const rs = seg.map(x => x.rating).filter(v => typeof v === 'number');
    if (!rs.length) continue;
    const rng = Math.max.apply(null, rs) - Math.min.apply(null, rs);
    p5hist[rng] = (p5hist[rng] || 0) + 1;
    const line = c + ' 第' + (k + 1) + '档（' + seg.length + ' 条）rating 极差 ' + rng;
    if (rng > 2) p5bad.push(line);
    else if (rng === 2) p5rep.push(line + ' ' + JSON.stringify(rs));
  }
});
p5bad.forEach(x => note('P5-报出', '极差 > 2（rating 值域已扩，可评估恢复硬闸）：' + x));
sections.push(['P5 价格 × rating 自洽【报出项，非硬闸】', '极差 > 2 的档 ' + p5bad.length + ' · 极差分布 ' + JSON.stringify(p5hist) + '（rating 仅 3/4/5 → 原硬判据恒真不可达，已按 ORD-38 第五节降级为报出项）']);
p5rep.forEach(x => note('P5-报出', x));

/* =========================================================
 * P6 价格 × valueGrade 自洽（待复核清单，不 FAIL）
 * 判据：同品类同 style 内，S 级最低价 > A 级最高价 × 1.1 → 列出
 * ======================================================= */
const p6 = [];
cats.forEach(c => {
  const byStyle = {};
  (models[c] || []).forEach(x => {
    const s = String(x.style || '(空)').trim();
    (byStyle[s] = byStyle[s] || []).push(x);
  });
  Object.keys(byStyle).forEach(s => {
    const g = byStyle[s];
    const S = g.filter(x => x.valueGrade === 'S');
    const A = g.filter(x => x.valueGrade === 'A');
    if (!S.length || !A.length) return;
    const sLo = Math.min.apply(null, S.map(x => x.price[0]));
    const aHi = Math.max.apply(null, A.map(x => x.price[1]));
    if (sLo > aHi * 1.1) p6.push(c + ' / ' + s + '：S 最低 ¥' + sLo + ' > A 最高 ¥' + aHi);
  });
});
sections.push(['P6 价格 × 评级倒挂（待复核，不判 FAIL）', p6.length + ' 组']);
p6.forEach(x => note('P6-待复核', x));

/* =========================================================
 * P7 无价格 / 格式异常
 * ======================================================= */
const p7 = [];
rows.forEach(({ catId, it }) => {
  const p = it.price;
  if (!Array.isArray(p)) { p7.push(catId + ' / ' + it.name + '：price 不是数组 → ' + JSON.stringify(p)); return; }
  if (p.length !== 2) { p7.push(catId + ' / ' + it.name + '：长度 ' + p.length); return; }
  if (typeof p[0] !== 'number' || typeof p[1] !== 'number') {
    p7.push(catId + ' / ' + it.name + '：非数字 → ' + JSON.stringify(p)); return;
  }
  if (!isFinite(p[0]) || !isFinite(p[1])) p7.push(catId + ' / ' + it.name + '：NaN/Infinity');
  if (p[0] <= 0 || p[1] <= 0) p7.push(catId + ' / ' + it.name + '：非正数 → ' + JSON.stringify(p));
});
p7.forEach(x => fail('P7', '价格格式异常：' + x));
sections.push(['P7 价格格式', '异常 ' + p7.length + ' 条']);

/* =========================================================
 * P8 评级分布合理性（只报不卡 —— 重分级是下一批的事）
 * ======================================================= */
const p8 = [];
const p8lines = [];
cats.forEach(c => {
  const a = models[c] || [];
  if (!a.length) return;
  const cnt = {};
  a.forEach(x => { cnt[x.valueGrade] = (cnt[x.valueGrade] || 0) + 1; });
  const list = Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x]);
  const top = list[0];
  const pct = cnt[top] / a.length;
  const line = c + ' n=' + a.length + ' ' + list.map(k => k + ':' + cnt[k] + '(' + Math.round(cnt[k] / a.length * 100) + '%)').join(' ');
  p8lines.push((pct > 0.6 ? '!! ' : '   ') + line);
  if (pct > 0.6) p8.push(line);
});
sections.push(['P8 单一评级占比 > 60%（只报不卡）', p8.length + ' 个品类']);
p8.forEach(x => note('P8-报出', x));
/* ORD-38 第三节：P8 清单重分级前不许删；「只报新增」= 基线名单（knownIds）之外的新条目
   逐条列出并标 NEW，基线内老条目不逐条刷屏（它们的评级分布在上面统计段里）。 */
const p8new = [];
rows.forEach(({ catId, it }) => {
  if (knownIds.size > 0 && !knownIds.has(it.id)) {
    p8new.push(catId + ' / ' + it.id + ' ' + it.name + ' grade=' + it.valueGrade);
  }
});
sections.push(['P8-NEW 相对基线新增条目的评级（标 NEW，只报不卡）', p8new.length + ' 条（基线名单 ' + knownIds.size + ' 条不逐条列）']);
p8new.forEach(x => note('P8-NEW', x));

/* =========================================================
 * P9 新条目准入 + 价格过期
 * 硬：id 不在基线 knownIds 里的 → 必须带 priceSource / priceChecked(YYYY-MM-DD)
 *     且 priceWide 时必须带 priceNote
 * 报：priceChecked 距今天数 > 90 → 「价格过期」清单
 * ======================================================= */
/* ORD-38：TODAY 不再写死（原写死 2026-11-30 —— 新条目 2026-12-29 核价会算出负数天）。
   用运行时当天 00:00（+08:00），P9 stale 判定与「价格时效」陈述都跟着真实日期走。 */
const TODAY = (() => {
  const d = new Date();
  return new Date(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + 'T00:00:00+08:00');
})();
const DAY = 86400000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const p9new = [], p9bad = [], p9stale = [], p9noDate = [];
rows.forEach(({ catId, it }) => {
  const isNew = knownIds.size > 0 && !knownIds.has(it.id);
  if (isNew) {
    p9new.push(catId + ' / ' + it.name + '（' + it.id + '）');
    if (!has(it.priceSource)) p9bad.push(it.id + ' ' + it.name + '：新增条目缺 priceSource');
    if (!has(it.priceChecked) || !DATE_RE.test(String(it.priceChecked))) {
      p9bad.push(it.id + ' ' + it.name + '：新增条目缺 priceChecked 或格式不是 YYYY-MM-DD');
    }
    if (it.priceWide === true && !has(it.priceNote)) {
      p9bad.push(it.id + ' ' + it.name + '：新增条目标了 priceWide 却没写 priceNote');
    }
  }
  if (has(it.priceChecked) && DATE_RE.test(String(it.priceChecked))) {
    const d = new Date(String(it.priceChecked) + 'T00:00:00+08:00');
    const days = Math.floor((TODAY - d) / DAY);
    if (days > 90) p9stale.push(it.id + ' ' + it.name + '：核价于 ' + it.priceChecked + '，已 ' + days + ' 天');
  } else if (!isNew) {
    p9noDate.push(it.id + ' ' + it.name);
  }
});
p9bad.forEach(x => fail('P9', '准入字段不全：' + x));
sections.push(['P9 新条目准入（硬）', '相对基线新增 ' + p9new.length + ' 条 · 字段不全 ' + p9bad.length + ' 条']);
sections.push(['P9-报出 价格过期 > 90 天', p9stale.length + ' 条']);
sections.push(['P9-报出 老条目无核价日期', p9noDate.length + ' / ' + total + ' 条 —— 这是全站价格的底色：没有任何一条能追溯到具体日期与来源']);
if (p9stale.length) p9stale.slice(0, 20).forEach(x => note('P9-过期', x));

/* 价格时效陈述 —— 这是审计结论，必须每次跑都打出来 */
const checkedDates = rows.map(r => r.it.priceChecked).filter(v => has(v) && DATE_RE.test(String(v))).sort();
const latestChecked = checkedDates.length ? checkedDates[checkedDates.length - 1] : '(无)';
const latestCount = checkedDates.filter(v => v === latestChecked).length;
sections.push(['价格时效（审计结论）', '数据头部只写「2026-10 参考行情」（无日）· 站上有 priceChecked 的 ' + checkedDates.length + ' 条，最新 = ' + latestChecked + '（' + latestCount + ' 条）· 其余 ' + p9noDate.length + ' 条无日期']);

/* ---------------- 范围决定（不做的事，ORD-38 第四节） ---------------- */
const DECISIONS = [
  {
    date: '2026-12-09', topic: 'HDD 机械硬盘', decision: '本批不做，不进库',
    source: 'ORD-38 第四节（总控决定）',
    reason: 'HDD 的选型维度（容量/转速/CMR-SMR/噪音）与 SSD 不同，现有 ssd schema 表达不了；' +
      '本批 7 类缺口里不含 HDD，避免为了凑数把机械盘塞进 ssd 品类造成排序与筛选失真。' +
      '等 ssd schema 补上介质/转速字段后再单独开批。'
  }
];
sections.push(['范围决定（本批不做）', DECISIONS.map(d => d.topic + '：' + d.decision + '（' + d.source + '）').join('；')]);

/* ---------------- 基线重写 ---------------- */
if (WRITE_BASELINE) {
  const legacyConflicts = {};
  groups.forEach(g => {
    const ranges = g.list.map(x => [x.price[0], x.price[1]]);
    let dispute = false;
    for (let i = 0; i < ranges.length; i++) {
      for (let j = i + 1; j < ranges.length; j++) if (!dup.overlaps(ranges[i], ranges[j])) dispute = true;
    }
    const lo = Math.min.apply(null, ranges.map(r => r[0]));
    const hi = Math.max.apply(null, ranges.map(r => r[1]));
    const maxW = Math.max.apply(null, ranges.map(r => r[1] - r[0]));
    const wide = (hi - lo) / Math.max(1, maxW) > 1.5;
    if (!dispute && !wide) return;
    legacyConflicts[conflictKey(g.catId, g.list[0])] = {
      sig: JSON.stringify(ranges.slice().sort((a, b) => a[0] - b[0])),
      name: g.catId + ' / ' + g.brand + ' ' + g.model,
      dispute: dispute, wide: wide,
      reason: '2026-11-30 建档：两条记录核价时点不同（一条 2026-10 区间价、一条单点价），本批不修，列入数据债'
    };
  });
  const out = {
    generatedAt: '2026-11-30',
    note: '价格闸棘轮基线。存量冲突按「组指纹」豁免；区间一改指纹就变 → 立即 FAIL。--write-baseline 重写。',
    total: total,
    knownIds: rows.map(r => r.it.id),
    legacyConflicts: legacyConflicts,
    decisions: DECISIONS
  };
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(out, null, 1) + '\n', 'utf8');
  console.log('基线已写入 ' + path.relative(ROOT, BASELINE_FILE) + '：' + rows.length + ' 个 id · ' + Object.keys(legacyConflicts).length + ' 组存量冲突');
  process.exit(0);
}

/* ---------------- 输出 ---------------- */
if (AS_JSON) {
  console.log(JSON.stringify({ total: total, fails: fails, notes: notes, sections: sections }, null, 2));
} else {
  console.log('== 价格质量闸 · ' + total + ' 条记录 · ' + cats.length + ' 个品类 ==\n');
  sections.forEach(([t, v]) => console.log('  ' + t + '\n    → ' + v));
  if (notes.length) {
    console.log('\n-- 报出清单（不影响退出码，但每次都要看得见）--');
    notes.forEach(n => console.log('  [' + n.id + '] ' + n.msg));
  }
  if (fails.length) {
    console.log('\n-- 硬 FAIL --');
    fails.forEach(f => console.log('  FAIL ' + f.id + ' ' + f.msg));
  }
}
const hard = fails.length;
const hardJudged = ['P1', 'P2', 'P3', 'P3-重叠', 'P4', 'P7', 'P9'].filter(id => !fails.some(f => f.id === id)).length;
if (!AS_JSON) {
  console.log('\n结果：硬判据 PASS ' + hardJudged + ' / FAIL ' + fails.length +
    ' · 报出项 ' + notes.length + ' 条 · 统计段 ' + sections.length + ' 段');
}
if (hard) {
  if (!AS_JSON) console.log('（硬项 ' + hard + ' 条未过 —— 价格闸不绿，拓库不许开）');
  process.exit(1);
}
process.exit(0);
