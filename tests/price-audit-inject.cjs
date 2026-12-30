#!/usr/bin/env node
/* 价格闸的注入自证 —— 证明每条判据真能抓住错，而不是「看起来对」
 *
 * 三件套（ORD-32 定的新契约）：
 *   恒真测试   每条硬判据至少有一个注入能让它变红（否则这条判据是摆设）
 *   误报测试   原始数据跑一遍必须 0 FAIL（否则闸会吵，吵了就会被关掉）
 *   真阳性测试 注入后必须**对应那条判据**变红，不是「有 FAIL 就算」
 *
 * 做法：把 js/models-data.js 原文 + 一段 mutation 代码拼成临时文件，
 *      用 `price-audit.cjs --data <临时文件> --json` 跑，读回 fails 里的判据 id。
 *
 * 用法：node tests/price-audit-inject.cjs
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'js/models-data.js');
const raw = fs.readFileSync(SRC, 'utf8');

/* 读出原始数据，用来挑注入目标 */
const ctx = { window: {} };
ctx.window.window = ctx.window;
vm.createContext(ctx);
['js/models-data.js', 'js/dup-core.js'].forEach(f => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
});
const M = ctx.window.PC_MODELS;
const DUP = ctx.PCDup;

/* 找一组「价格完全一致」的重复组 —— 这是当前最健康的状态，适合当注入起点 */
let target = null;
DUP.scanGroups(M).forEach(g => {
  if (target || g.list.length !== 2) return;
  const a = g.list[0].price, b = g.list[1].price;
  if (a[0] === b[0] && a[1] === b[1] && a[1] - a[0] >= 2) {
    target = { catId: g.catId, idA: g.list[0].id, idB: g.list[1].id, lo: a[0], hi: a[1] };
  }
});
if (!target) { console.error('FATAL 找不到「价格完全一致」的重复组做注入起点'); process.exit(2); }

/* 找一个没有 priceWide 的普通条目 */
let plain = null;
Object.keys(M).forEach(c => M[c].forEach(x => {
  if (!plain && !x.priceWide && x.price[1] - x.price[0] >= 1) plain = { catId: c, id: x.id, lo: x.price[0], hi: x.price[1] };
}));
/* 找一个 rating 最低、价格最高的条目做 P5 注入 */
let pricey = null;
['monitor', 'gpu', 'phone', 'laptop'].forEach(c => (M[c] || []).forEach(x => {
  if (!pricey || x.price[0] > pricey.price[0]) pricey = { catId: c, id: x.id, price: x.price };
}));

const inner = target.hi - target.lo;

/* 用例表：mutate 是拼在原文后面的 JS 片段 */
const CASES = [
  {
    id: 'R0', kind: '误报测试', title: '原始数据不做任何改动',
    expectFails: [], expectZero: true,
    mutate: ''
  },
  {
    id: 'I1', kind: '真阳性', title: 'P1 把 ' + target.idA + ' 的价格改成 [800,300]（下限大于上限）',
    expectFails: ['P1'],
    mutate: `M['${target.catId}'].forEach(x=>{ if(x.id==='${target.idA}') x.price=[800,300]; });`
  },
  {
    id: 'I2', kind: '真阳性', title: 'P2 把 ' + plain.id + ' 改成 [100,900]（宽 8x，未标 priceWide）',
    expectFails: ['P2'],
    mutate: `M['${plain.catId}'].forEach(x=>{ if(x.id==='${plain.id}'){ x.price=[100,900]; delete x.priceWide; } });`
  },
  {
    id: 'I3', kind: '真阳性', title: 'P2 标了 priceWide 却删掉 priceNote（宽区间必须有理由）',
    expectFails: ['P2'],
    mutate: `M['${plain.catId}'].forEach(x=>{ if(x.id==='${plain.id}'){ x.price=[100,900]; x.priceWide=true; delete x.priceNote; } });`
  },
  {
    id: 'I4', kind: '真阳性', title: 'P3 把同型号第二条改成互斥区间 [' + (target.hi + 500) + ',' + (target.hi + 800) + ']',
    expectFails: ['P3'],
    mutate: `M['${target.catId}'].forEach(x=>{ if(x.id==='${target.idB}') x.price=[${target.hi + 500},${target.hi + 800}]; });`
  },
  {
    id: 'I5', kind: '真阳性', title: 'P4 把同型号第二条改成 [' + (target.lo + inner - 1) + ',' + (target.lo + 2 * inner - 1) + ']（仍相交，但并集虚胖）',
    expectFails: ['P4'], expectAbsent: ['P3'],
    mutate: `M['${target.catId}'].forEach(x=>{ if(x.id==='${target.idB}') x.price=[${target.lo + inner - 1},${target.lo + 2 * inner - 1}]; });`
  },
  {
    id: 'I6', kind: '报出型', title: 'P5 把 ' + pricey.id + ' 的 rating 改成 1，同档另一条改成 5（极差 4）—— P5 已降级为报出项，必须只报不卡',
    expectFails: [], expectZero: true, expectReport: 'P5-报出',
    mutate: `
      var arr = M['${pricey.catId}'];
      var hiId = '${pricey.id}';
      arr.forEach(x=>{ if(x.id===hiId) x.rating=1; });
      var sorted = arr.slice().sort((a,b)=>a.price[0]-b.price[0]);
      var q4 = sorted.slice(Math.floor(sorted.length*3/4));
      var other = q4.filter(x=>x.id!==hiId)[0];
      if (other) other.rating = 5;
    `
  },
  {
    id: 'I7', kind: '真阳性', title: 'P7 把 ' + plain.id + ' 的价格改成字符串 ["800",300]',
    expectFails: ['P7'],
    mutate: `M['${plain.catId}'].forEach(x=>{ if(x.id==='${plain.id}') x.price=['800',300]; });`
  },
  {
    id: 'I8', kind: '报出型', title: 'P8 把 wearable 全设成 A（单一评级 100%）—— 必须只报不卡',
    expectFails: [], expectZero: true, expectReport: 'wearable',
    mutate: `M['wearable'].forEach(x=>{ x.valueGrade='A'; });`
  },
  {
    id: 'I9', kind: '真阳性', title: 'P9 新增一条没有 priceSource / priceChecked 的记录',
    expectFails: ['P9'],
    mutate: `M['dock'].push({ id:'zz-test-1', brand:'测试', model:'占位拓展坞', name:'测试占位拓展坞', searchName:'测试占位拓展坞', style:'便携拓展坞', price:[100,120], rating:4, valueGrade:'A', valueNote:'注入用例', use:['office'], audience:['office'], tags:[], specs:'测试', compat:'测试' });`
  },
  {
    id: 'I10', kind: '报出型', title: 'P6 把一条 S 级记录价格抬到 99999 —— 必须进待复核清单且不 FAIL',
    expectFails: [], expectZero: true, expectReport: 'P6-待复核',
    mutate: `
      var s = null;
      Object.keys(M).forEach(c=>M[c].forEach(x=>{ if(!s && x.valueGrade==='S') s={c:c,id:x.id}; }));
      M[s.c].forEach(x=>{ if(x.id===s.id) x.price=[99999,100000]; });
    `
  },
  {
    id: 'I11', kind: '真阳性', title: 'P3-重叠 新增条目与同型号记录价格重叠但不相等（ORD-38 第五节新硬判据）',
    expectFails: ['P3-重叠'], expectAbsent: ['P3', 'P4', 'P9'],
    mutate: `M['stand'].push({ id:'zz-test-2', brand:'佳翼', model:'iBrace-X 磁吸显卡支架', name:'佳翼 iBrace-X 磁吸显卡支架（注入重复）', searchName:'佳翼 iBrace-X 磁吸显卡支架', style:'显卡支架', price:[28,35], rating:5, valueGrade:'A', valueNote:'注入用例', use:['game'], audience:['gamer'], tags:[], specs:'测试', compat:'测试', priceSource:'注入来源', priceChecked:'2026-12-29', priceNote:'注入' });`
  }
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-audit-'));
const AUDIT = path.join(ROOT, 'tests/price-audit.cjs');
const BOOT = '\n;(function(){\n  var M = window.PC_MODELS;\n  %MUT%\n})();\n';

function run(mutate) {
  const f = path.join(tmpDir, 'case-' + Math.random().toString(36).slice(2) + '.js');
  fs.writeFileSync(f, raw + BOOT.replace('%MUT%', mutate || ''), 'utf8');
  let out = '';
  try {
    out = execFileSync(process.execPath, [AUDIT, '--data', f, '--json'], { encoding: 'utf8', cwd: ROOT });
  } catch (e) {
    out = (e.stdout || '').toString();
  }
  const json = JSON.parse(out.slice(out.indexOf('{')));
  return json;
}

/* ===== ORD-38 新契约：mutation 必须证明真的落到了靶上 =====
 * 审计 ORD-36/37 指出：注入实验如果改的是「别的记录 / 字段没被用到」，
 * 闸照样 PASS —— 那不是「规则正确」，是「空注入」。
 * 所以每个场景跑之前先 diff 一次数据：打印「靶 id / 字段 / 改前 / 改后」，
 * 改前改后相同 → 主动报「空注入」并把该场景作废（记 FAIL）。 */
function snapOf(Mx) {
  const o = {};
  Object.keys(Mx).forEach(c => (Mx[c] || []).forEach(x => { o[c + '|' + x.id] = JSON.stringify(x); }));
  return o;
}
const BASE_SNAP = snapOf(M);
function mutatedSnap(mutate) {
  const c2 = { window: {} };
  c2.window.window = c2.window;
  vm.createContext(c2);
  vm.runInContext(raw + BOOT.replace('%MUT%', mutate || ''), c2, { filename: 'mutated.js' });
  return snapOf(c2.window.PC_MODELS);
}
function diffFields(base, now) {
  const keys = new Set(Object.keys(base).concat(Object.keys(now)));
  const diffs = [];
  keys.forEach(k => {
    const a = base[k], b = now[k];
    if (a === b) return;
    if (a === undefined) { diffs.push({ target: k, field: '(新增整条)', before: '(无)', after: (JSON.parse(b).name || '') }); return; }
    if (b === undefined) { diffs.push({ target: k, field: '(被删除)', before: '(有)', after: '(无)' }); return; }
    const A = JSON.parse(a), B = JSON.parse(b);
    const fields = new Set(Object.keys(A).concat(Object.keys(B)));
    fields.forEach(f => {
      const va = JSON.stringify(A[f]), vb = JSON.stringify(B[f]);
      if (va !== vb) diffs.push({ target: k, field: f, before: va === undefined ? '(无)' : va, after: vb === undefined ? '(无)' : vb });
    });
  });
  return diffs;
}
function showDiffs(diffs) {
  if (!diffs.length) return;
  diffs.slice(0, 6).forEach(d => {
    console.log('        改动落地: ' + d.target + ' . ' + d.field + '  ' + d.before + ' → ' + d.after);
  });
  if (diffs.length > 6) console.log('        ... 另有 ' + (diffs.length - 6) + ' 处字段改动');
}

console.log('== 价格闸 · 注入自证 ==');
console.log('注入起点（重复组）: ' + target.catId + ' ' + target.idA + ' / ' + target.idB + ' = [' + target.lo + ',' + target.hi + ']');
console.log('P2 注入目标: ' + plain.catId + ' ' + plain.id);
console.log('P5 注入目标: ' + pricey.catId + ' ' + pricey.id);
console.log('');

let pass = 0, failCount = 0;
CASES.forEach(c => {
  const diffs = diffFields(BASE_SNAP, mutatedSnap(c.mutate));
  const r = run(c.mutate);
  const ids = new Set(r.fails.map(f => f.id));
  const errs = [];
  /* 空注入判定：除 R0（本来就不改数据）外，必须有至少 1 处字段真的变了 */
  if (c.id === 'R0') {
    if (diffs.length !== 0) errs.push('R0 不该改动任何数据，实测改了 ' + diffs.length + ' 处 = 基线自身有问题');
  } else if (diffs.length === 0) {
    errs.push('空注入：mutate 跑完数据一个字节都没变（靶子没打中），该场景作废');
  }
  if (c.expectZero && r.fails.length !== 0) {
    errs.push('期望 0 FAIL，实测 ' + r.fails.length + ' 条：' + r.fails.map(f => f.id).join(','));
  }
  c.expectFails.forEach(id => { if (!ids.has(id)) errs.push('期望 ' + id + ' 变红，没红'); });
  (c.expectAbsent || []).forEach(id => { if (ids.has(id)) errs.push('不应波及 ' + id + ' 却红了'); });
  if (c.expectReport) {
    const hit = r.notes.some(n => (n.id + ' ' + n.msg).indexOf(c.expectReport) >= 0);
    if (!hit) errs.push('期望报出清单含「' + c.expectReport + '」，没找到');
  }
  if (errs.length) {
    failCount++;
    console.log('  FAIL ' + c.id + ' [' + c.kind + '] ' + c.title);
    errs.forEach(e => console.log('        → ' + e));
    console.log('        实测 FAIL 判据: ' + (r.fails.map(f => f.id).join(',') || '(无)'));
    if (c.id !== 'R0') showDiffs(diffs);
  } else {
    pass++;
    console.log('  PASS ' + c.id + ' [' + c.kind + '] ' + c.title +
      ' → ' + (r.fails.length ? '红了 ' + [...new Set(r.fails.map(f => f.id))].join(',') : '未红（按设计）'));
    if (c.id !== 'R0') showDiffs(diffs);
  }
});

/* 恒真自检：7 条硬判据每条都要在用例表里出现过 */
const covered = new Set();
CASES.forEach(c => c.expectFails.forEach(id => covered.add(id)));
const HARD = ['P1', 'P2', 'P3', 'P3-重叠', 'P4', 'P7', 'P9'];
const missing = HARD.filter(id => !covered.has(id));
if (missing.length) {
  failCount++;
  console.log('\n  FAIL 恒真自检：硬判据 ' + missing.join(',') + ' 没有任何注入用例覆盖 = 摆设');
} else {
  pass++;
  console.log('\n  PASS 恒真自检：' + HARD.length + ' 条硬判据全部有注入用例覆盖');
}

console.log('\n结果：PASS ' + pass + ' / FAIL ' + failCount + '（每个场景都已 diff 验证改动真的落到靶上；空注入会记 FAIL）');
fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(failCount ? 1 : 0);
