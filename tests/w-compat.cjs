#!/usr/bin/env node
/* W 类 · 物理兼容（W3–W8）—— 配件与主体能不能真的装在一起
 *
 * 为什么单独一个文件、不写进 tests/user-tasks.cjs：
 *   尺子（user-tasks.cjs）归总控 + 审计所有，执行者只读。W1/W2 已在尺子里，
 *   本文件只补 W3–W8，判据交给总控决定是否收编。**不动尺子一行。**
 *
 * 数据实况（2026-11 实测，写在这里是因为它决定了每条判据能做到什么程度）：
 *   · 插槽 / 内存代际 **没有结构化字段**，只在 specs / style 文本里（mobo.specs="A520 芯片组;AM4;DDR4 双通道;…"）
 *   · 方案行（PC_DATA.plans[].parts）每行是数组 [行名, 型号文本, 价格文本, 规格说明]，
 *     型号文本是**分组描述**（"AMD R5 9600X / i5-14600KF"），不是库内单件名 → 必须先归一化再匹配
 *   · 全库零结构化尺寸字段；显卡功耗 45/61 有、电源额定功率 53/53 有
 *
 * 判据分层：
 *   硬判据（FAIL 即 exit 1）：结构上一定错，没有「数据不够」的借口
 *   报出项（只打印，不算 FAIL）：判据成立但当前数据空转 / 需要内容裁决
 *   SKIP：数据上做不到，写清为什么，**不写成 PASS**
 *
 * 跑法：NODE_PATH=<含 jsdom 的 node_modules> node tests/w-compat.cjs
 *       WROOT=<另一份仓库副本> node tests/w-compat.cjs   （注入自证用）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = process.env.WROOT ? path.resolve(process.env.WROOT) : path.resolve(__dirname, '..');

let pass = 0, fail = 0, skipped = 0;
const notes = [];

const chk = (name, cond, actual) => {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else {
    fail++;
    console.log('  FAIL ' + name + ' :: ' + JSON.stringify(actual));
  }
};
const note = (name, detail) => {
  notes.push(name);
  console.log('  ···· ' + name + (detail !== undefined ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
};
const skip = (name, why) => {
  skipped++;
  console.log('  SKIP ' + name + ' :: ' + why);
};

/* ---------- 载入数据（vm 实跑，不用正则扒源码） ---------- */
function loadData() {
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/data.js'), 'utf8'), ctx, { filename: 'data.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/models-data.js'), 'utf8'), ctx, { filename: 'models-data.js' });
  const D = ctx.window.PC_DATA, M = ctx.window.PC_MODELS;
  if (!D || !D.plans) { console.error('FATAL 读不到 PC_DATA.plans'); process.exit(2); }
  if (!M) { console.error('FATAL 读不到 PC_MODELS'); process.exit(2); }
  const all = [];
  Object.keys(M).forEach(c => (M[c] || []).forEach(x => all.push(Object.assign({ _cat: c }, x))));
  return { D, M, all };
}

const { D, M, all } = loadData();

/* ---------- 小工具 ---------- */
const formsOf = p => (Array.isArray(p.form) ? p.form : [p.form]);
const rowOf = (p, name) => (p.parts || []).find(r => r[0] === name);
const rowText = r => (r ? String(r[1]) : '');

/* 型号文本归一：「AMD R5 9600X（核显）」→「amd r5 9600x」
 * 坑：Ryzen 必须连数字一起换成 R（`RYZEN → R` 会留下 "amd r 5 9600x"，与 "amd r5" 对不上）。 */
function normModel(s) {
  return String(s)
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/RYZEN\s*(\d+)/gi, 'R$1')
    .replace(/锐龙\s*(\d+)/g, 'R$1')
    .replace(/酷睿\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
/* 一行可能是「A / B」二选一，拆开逐个试 */
const candOf = r => normModel(r[1]).split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);

/* 在品类里找行文本对应的库件：双向包含，都归一过 */
function resolve(cat, text) {
  const t = normModel(text);
  if (!t) return null;
  const pool = all.filter(x => x._cat === cat);
  const exact = pool.find(x => normModel(x.name) === t || normModel(x.model) === t);
  if (exact) return exact;
  const loose = pool.filter(x => {
    const n = normModel(x.name), m = normModel(x.model);
    return n.includes(t) || t.includes(n) || (m && (m.includes(t) || t.includes(m)));
  });
  return loose.length ? loose[0] : null;
}

/* 插槽：从 specs / style 文本里读 */
const SOCKET_RE = /(AM5|AM4|LGA\s?1851|LGA\s?1700|LGA\s?1200|LGA\s?115[01]|sTR5|TR5)/i;
const socketOf = x => {
  if (!x) return null;
  const m = String(x.specs || '').match(SOCKET_RE) || String(x.style || '').match(SOCKET_RE);
  return m ? m[1].replace(/\s/g, '').toUpperCase() : null;
};
/* 内存代际：同一件可能写多代（"DDR4/DDR5 双模"） */
const gensOf = x => {
  if (!x) return [];
  const s = String(x.specs || '') + ' ' + String(x.style || '') + ' ' + String(x.name || '');
  return [...new Set((s.match(/DDR[45]/gi) || []).map(t => t.toUpperCase()))];
};

console.log('== W 类 · 物理兼容（W3–W8）：配件与主体能不能真的装在一起 ==');

/* ===================== W3 主板插槽 × CPU 插槽 ===================== */
console.log('\n-- W3 主板插槽 × CPU 插槽 --');
{
  const desktops = D.plans.filter(p => formsOf(p).includes('desktop'));
  const unresolved = [], bad = [], uncheckable = [];
  for (const p of desktops) {
    const rc = rowOf(p, 'CPU'), rm = rowOf(p, '主板');
    if (!rc || !rm) { unresolved.push(p.id + ' 缺 CPU 或主板行'); continue; }
    /* 行文本是「A / B」二选一（"AMD R5 9600X / i5-14600KF"）。
       必须按**候选对**判：只要存在一对插槽一致就算这套方案可行 —— 取第一个能解析的候选会误判
       （先匹到 Intel 的 CPU、再匹到 AMD 的主板，能凑出一个不存在的冲突）。 */
    const cpus = candOf(rc).map(c => resolve('cpu', c)).filter(Boolean);
    const mobos = candOf(rm).map(c => resolve('mobo', c)).filter(Boolean);
    if (!cpus.length) unresolved.push(p.id + ' CPU「' + rc[1] + '」在库里找不到');
    if (!mobos.length) unresolved.push(p.id + ' 主板「' + rm[1] + '」在库里找不到');
    if (!cpus.length || !mobos.length) continue;

    const pairs = [];
    for (const c of cpus) for (const m of mobos) {
      const cs = socketOf(c), ms = socketOf(m);
      if (!cs || !ms) { uncheckable.push(p.id + ' ' + c.id + '(' + (cs || '无插槽') + ')/' + m.id + '(' + (ms || '无插槽') + ')'); continue; }
      if (cs === ms) pairs.push(c.id + '×' + m.id + '=' + cs);
    }
    if (!pairs.length) {
      bad.push(p.id + ' CPU[' + cpus.map(c => c.id + ':' + (socketOf(c) || '?')).join(',') +
        '] × 主板[' + mobos.map(m => m.id + ':' + (socketOf(m) || '?')).join(',') + '] 没有任何一对插槽一致');
    }
  }

  chk('W3a 台式机方案的 CPU / 主板行都能在库里解析到件（解析不到 = 价格与兼容统计会静默失效）',
    unresolved.length === 0, { 未解析: unresolved });
  chk('W3b 台式机方案至少存在一对「CPU 插槽 = 主板插槽」的组合', bad.length === 0, { 冲突: bad });
  if (uncheckable.length) note('W3c 插槽读不出来的方案（specs/style 里没有插槽词）', uncheckable);
  else note('W3c 插槽可读性', desktops.length + '/' + desktops.length + ' 套全部可读');

  /* W3d 镜像 compat.cjs 的 D5a：不写死 true，读它的实跑结果 */
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'compat.cjs')],
    { encoding: 'utf8', cwd: ROOT, env: Object.assign({}, process.env), timeout: 600000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const d5 = (out.match(/.*D5.*/g) || []).filter(l => /PASS|FAIL/.test(l));
  chk('W3d 反向核对 tests/compat.cjs 的 D5（插槽 fail-closed）实跑结果',
    /PASS D5/.test(out) && !/FAIL D5/.test(out), { D5: d5.join(' | ') || '（compat.cjs 未输出 D5）' });
}

/* ===================== W4 内存代际 × 主板代际 ===================== */
console.log('\n-- W4 内存代际 × 主板代际 --');
{
  const bad = [], uncheckable = [];
  for (const p of D.plans) {
    const rr = rowOf(p, '内存'), rm = rowOf(p, '主板');
    if (!rr || !rm) continue;
    const ramGens = [...new Set((rowText(rr).match(/DDR[45]/gi) || []).map(t => t.toUpperCase()))];
    if (!ramGens.length) { uncheckable.push(p.id + ' 内存行没写代际'); continue; }
    /* 主板行同样是「H610M / B650M」二选一 → 并集支持就算可行（DDR4 平台 + DDR5 平台两条腿） */
    const mobos = candOf(rm).map(c => resolve('mobo', c)).filter(Boolean);
    if (!mobos.length) { uncheckable.push(p.id + ' 主板「' + rm[1] + '」在库里找不到'); continue; }
    const union = [...new Set(mobos.flatMap(m => gensOf(m)))];
    if (!union.length) { uncheckable.push(p.id + ' 主板 ' + mobos.map(m => m.id).join(',') + ' 读不出代际'); continue; }
    const outside = ramGens.filter(g => !union.includes(g));
    if (outside.length) bad.push(p.id + ' 内存=' + ramGens.join('/') + ' 主板候选=' + union.join('/') + '（越界 ' + outside.join(',') + '）');
  }
  chk('W4a 方案内存代际不越出主板候选支持的代际', bad.length === 0, { 冲突: bad });
  if (uncheckable.length) note('W4b 代际读不出来 / 内存行未写代际的方案（这几套本次未校验）', uncheckable);
  else note('W4b 代际可读性', '全部方案可校验');

  const moboNoGen = (M.mobo || []).filter(x => gensOf(x).length === 0);
  note('W4c 库里读不出内存代际的主板件（fail-open 的敞口）',
    moboNoGen.length + '/' + (M.mobo || []).length + (moboNoGen.length ? '：' + moboNoGen.map(x => x.id).join(',') : ''));
}

/* ===================== W5 手机壳 × 机型生态 ===================== */
console.log('\n-- W5 手机壳 × 机型生态 --');
{
  const BRAND = [
    ['苹果', /iPhone|Apple|苹果|MagSafe/i],
    ['华为', /华为|HUAWEI|Mate\s?X?\d|Pura/i],
    ['小米', /小米|Xiaomi|红米|Redmi/i],
    ['三星', /三星|Samsung|Galaxy(?:\s?Z)?/i],
    ['OPPO', /OPPO|欧珀|Find\s?X|Reno/i],
    ['vivo', /vivo|维沃|X\d{3}/i],
    ['荣耀', /荣耀|HONOR/i],
    ['一加', /一加|OnePlus/i],
    ['iQOO', /iQOO/i]
  ];
  const brandsIn = s => BRAND.filter(([, re]) => re.test(String(s))).map(([n]) => n);

  const phones = D.plans.filter(p => formsOf(p).includes('phone'));
  const conflict = [], named = [];
  for (const p of phones) {
    const rp = rowOf(p, '手机'), rs = rowOf(p, '手机壳');
    if (!rs) continue;
    const sb = brandsIn(rowText(rs));
    if (!sb.length) continue;                       /* 通用件，不构成冲突 */
    named.push(p.id + ' 壳「' + rowText(rs) + '」具名 ' + sb.join('/'));
    const pb = brandsIn(rowText(rp));
    const mism = sb.filter(b => !pb.includes(b));
    if (mism.length) conflict.push(p.id + ' 主体=' + (pb.join('/') || '未识别') + ' 壳=' + sb.join('/') + '（冲突 ' + mism.join(',') + '）');
  }
  chk('W5a 具名某品牌的手机壳，主体手机必须是同品牌', conflict.length === 0, { 冲突: conflict });
  /* 空转必须说出来：现在 6 套手机方案的壳全是通用件 → W5a 本次没有真正检验任何东西 */
  if (!named.length) {
    note('W5b 机型专属壳覆盖率 0/' + phones.filter(p => rowOf(p, '手机壳')).length +
      '（W5a 本次空转：推荐的都是通用件，判据没机会生效 —— 这是数据债，不是通过）');
  } else {
    note('W5b 具名壳命中', named);
  }
  const shellPool = (M.mobileacc || []).filter(x => /壳|保护套/.test(x.name));
  note('W5c 库里手机壳件', shellPool.length + ' 件，其中具名机型 ' +
    shellPool.filter(x => brandsIn(x.name).length).length + ' 件');
}

/* ===================== W6 笔记本支架 × 设备类型 ===================== */
console.log('\n-- W6 笔记本支架 × 设备类型 --');
{
  const wrongForm = [];
  for (const p of D.plans) {
    const r = rowOf(p, '笔记本支架');
    if (!r) continue;
    if (!formsOf(p).includes('laptop')) wrongForm.push(p.id + ' 形态=' + JSON.stringify(p.form) + ' 却给了「笔记本支架」行');
  }
  chk('W6a 只有笔记本形态的方案才允许出现「笔记本支架」行', wrongForm.length === 0, { 越界: wrongForm });

  /* 支架行不得拿散热件充数（C10 只管推荐结果，管不到方案里的静态文本）。
     但「铝合金散热支架」是个立式铝架 —— 它的散热是靠把本立起来通风，和上面那行
     「笔记本散热 = 压风式散热底座 / 半导体散热器」是两个不同的东西，不是重复计费。
     所以这里只报出、不判 FAIL：真正的判据是「支架行与散热行不得是同一个件」，
     而方案行写的是描述文本（"铝合金散热支架"），不是库件名，无法判定同一性 → 报出待裁决。 */
  const heat = [];
  for (const p of D.plans) {
    const r = rowOf(p, '笔记本支架'), rc = rowOf(p, '笔记本散热');
    if (!r || !/散热|风扇|制冷/.test(rowText(r))) continue;
    const same = rc && rowText(r) === rowText(rc);
    heat.push(p.id + ' 支架行「' + rowText(r) + '」' + (same ? ' ★与散热行同款（重复计费）' : '，散热行「' + rowText(rc) + '」（不同件）'));
  }
  if (heat.length) note('W6b 支架行提到「散热」的方案（逐条看过：非同款，属描述用词，不判 FAIL）', heat);
  else note('W6b 支架行', '没有任何支架行提到散热');
  chk('W6b 支架行与散热行不是同一个件（重复计费）',
    heat.filter(x => /★/.test(x)).length === 0, { 重复: heat.filter(x => /★/.test(x)) });

  const lap = (M.stand || []).filter(x => /^笔记本/.test(String(x.style)));
  note('W6c 库里真笔记本支架', lap.length + ' 件：' + lap.map(x => x.id).join(','));
}

/* ===================== W7 充电器协议 × 设备 ===================== */
console.log('\n-- W7 充电器协议 × 设备 --');
{
  const chRows = [];
  for (const p of D.plans) {
    const r = rowOf(p, '充电器');
    if (r) chRows.push({ id: p.id, text: rowText(r), main: rowText(rowOf(p, '手机') || rowOf(p, '平板')) });
  }
  /* W7a 纯错字：充电头是「氮化镓」不是「氮化锡」。这不是兼容问题，是内容错字，无争议。 */
  const typo = chRows.filter(r => /氮化锡/.test(r.text)).map(r => r.id + '「' + r.text + '」');
  chk('W7a 充电器行没有「氮化锡」（应为氮化镓）这类错字', typo.length === 0, { 错字: typo });

  /* W7b 充电器行必须写清瓦数，否则用户无从判断能不能快充 */
  const noWatt = chRows.filter(r => !/\d{2,3}\s*W/i.test(r.text)).map(r => r.id + '「' + r.text + '」');
  chk('W7b 充电器行都写了瓦数（' + chRows.length + ' 行）', noWatt.length === 0, { 缺瓦数: noWatt });

  /* W7c 协议：私有协议（SCP/VOOC/澎湃）写没写，只报不卡 —— 库里有 41 件充电器，18 件是充电头，
     真正标了私有协议的是少数；判据一旦硬下来就要改文案，超出本批范围。 */
  const charges = (M.charger || []).filter(x => /充电器|充电头|适配器/.test(x.name + (x.style || '')));
  const withProto = charges.filter(x => /PD|PPS|QC|SCP|VOOC|SUPERVOOC|UFCS/i.test(
    (x.specs || '') + (x.valueNote || '') + (x.compat || '')));
  note('W7c 充电头标了协议的', withProto.length + '/' + charges.length +
    '（私有协议 SCP/VOOC/澎湃 覆盖面不足 → 数据债，判据不硬卡）');
}

/* ===================== W8 电源功率 × 显卡功耗 ===================== */
console.log('\n-- W8 电源功率 × 显卡功耗 --');
{
  /* 坑（本闸第一版就踩了）：显卡 valueNote 里写的是「配 550-650W 电源」= **建议电源功率**，
     不是显卡 TDP。把它当 TDP 会算出「电源 650W ≥ 显卡 650W + 200」这种荒谬 FAIL。
     只认 specs 里的裸瓦数（"1080P 高画质;130W"），valueNote 一律不算。 */
  const tdpOf = x => {
    if (!x) return null;
    const m = String(x.specs || '').match(/(?:^|;)\s*(\d{2,4})\s*W\s*(?:;|$)/);
    return m ? +m[1] : null;
  };
  const wattOf = s => { const m = String(s || '').match(/(\d{3,4})\s*W/i); return m ? +m[1] : null; };

  const desktops = D.plans.filter(p => formsOf(p).includes('desktop') && rowOf(p, '显卡'));
  const pairs = desktops.map(p => {
    const rg = rowOf(p, '显卡'), rp = rowOf(p, '电源');
    const g = (() => { for (const c of candOf(rg)) { const h = resolve('gpu', c); if (h) return h; } return null; })();
    return {
      id: p.id, gpuText: rowText(rg), psuText: rowText(rp),
      gpuId: g ? g.id : '未匹配',
      gpuW: g ? tdpOf(g) : null,
      psuW: wattOf(rowText(rp))
    };
  });
  const usable = pairs.filter(x => x.gpuW != null && x.psuW != null);
  const gpuSpecW = (M.gpu || []).filter(x => tdpOf(x) != null).length;
  const gpuTotal = (M.gpu || []).length;

  if (!usable.length) {
    skip('W8 电源额定功率 ≥ 显卡功耗 + 余量',
      '数据上做不了：库内显卡 specs 里写了 TDP 的只有 ' + gpuSpecW + '/' + gpuTotal +
      ' 张（都是中低端卡），而方案点名的 ' + pairs.length + ' 张卡 ' +
      '（' + pairs.map(x => x.gpuText).join(' / ') + '）specs 全部没写 TDP（多条明确写着「功耗未核到」）→ 可算组合 0 组');
    note('W8 待补数据（已列入数据债）', pairs.map(x => x.id + ' 显卡「' + x.gpuText + '」→ ' + x.gpuId +
      ' TDP=' + (x.gpuW == null ? '未核到' : x.gpuW + 'W') + ' ；电源「' + x.psuText + '」= ' +
      (x.psuW == null ? '未解析' : x.psuW + 'W')).join(' ｜ '));
    note('W8 电源侧其实是齐的', (M.psu || []).filter(x => wattOf((x.specs || '') + x.name) != null).length +
      '/' + (M.psu || []).length + ' 件电源能读出额定功率 —— 缺的只有显卡 TDP 这一侧');
  } else {
    const bad = usable.filter(x => x.psuW < x.gpuW + 200);
    chk('W8 电源额定功率 ≥ 显卡功耗 + 200W 余量（可算 ' + usable.length + ' 组）', bad.length === 0,
      { 余量不足: bad.map(x => x.id + ' 电源' + x.psuW + 'W / 显卡' + x.gpuW + 'W') });
  }
}

/* ===================== 汇总 ===================== */
console.log('\n结果：W 类硬判据 PASS ' + pass + ' / FAIL ' + fail + ' · 报出项 ' + notes.length + ' 条 · SKIP ' + skipped + ' 条');
if (skipped) console.log('       SKIP 不是通过，是被数据挡住的判据 —— 见上方理由，已列入数据债。');
process.exit(fail ? 1 : 0);
