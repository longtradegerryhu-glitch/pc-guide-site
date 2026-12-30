#!/usr/bin/env node
/* 品牌体验闸注入自证（ORD-40）—— B1–B12 每条判据都必须能被注入打红
 *
 * 为什么要它：恒真测试（干净数据必须绿）只是第一半；如果判据写成了永真，
 * 它照样每次 PASS，却什么都拦不住。这里对每条判据各做一次定向破坏，
 * 要求 brand-ux.cjs 输出里出现对应的 FAIL <编号>。
 *
 * 纪律（ORD-38 契约）：每次注入都先打印 靶文件 / 改前 / 改后；改前改后相同 = 空注入 = 该场景直接 FAIL。
 *
 * 跑法：NODE_PATH=<含 jsdom> node tests/brand-ux-inject.cjs
 * 退出码：任一场景没打红对应判据 → 1
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(os.tmpdir(), 'pcguide-brandux-inject-' + process.pid);
const clip = s => String(s).replace(/\s+/g, ' ').slice(0, 100);

function freshCopy() {
  try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (e) {}
  fs.mkdirSync(BASE, { recursive: true });
  fs.cpSync(ROOT, BASE, {
    recursive: true,
    filter: src => {
      const rel = path.relative(ROOT, src).replace(/\\/g, '/');
      if (!rel) return true;
      if (/^(node_modules|\.git|reports|output)(\/|$)/.test(rel)) return false;
      if (/\/wr-.*\.md$/.test('/' + rel)) return false;
      return true;
    }
  });
}

function edit(file, oldStr, newStr, tag) {
  const p = path.join(BASE, file);
  const s = fs.readFileSync(p, 'utf8');
  const count = s.split(oldStr).length - 1;
  if (count !== 1) throw new Error('锚点不唯一/找不到（' + count + '）：' + tag + ' @ ' + file);
  if (oldStr === newStr) throw new Error('空注入：改前改后相同 ' + tag);
  const out = s.replace(oldStr, newStr);
  fs.writeFileSync(p, out, 'utf8');
  console.log('        [注入 ' + tag + '] 靶: ' + file + ' | 改前: 「' + clip(oldStr) + '」 | 改后: 「' + clip(newStr) + '」');
}

const SCENARIOS = [
  {
    id: 'B1', title: '去掉 #accBrandSearch 的 id（搜索框消失）',
    mutate: () => edit('accessories.html', 'id="accBrandSearch"', 'id="accBrandSearchGone"', 'B1')
  },
  {
    id: 'B2', title: '品牌搜索过滤返回空（输入不再过滤）',
    mutate: () => edit('js/recommend.js',
      'shown = entries.filter(function (e) { return e.searchText.indexOf(q) > -1; });',
      'shown = [];', 'B2')
  },
  {
    id: 'B3', title: '把所有品牌塞进同一个字母组且不分块（还原平铺）',
    mutate: () => {
      edit('js/recommend.js', 'var BRAND_GROUP_CHUNK = 24;', 'var BRAND_GROUP_CHUNK = 1000;', 'B3-chunk');
      edit('js/recommend.js', 'var k = brandInitial(e.id);', 'var k = "A";', 'B3-letter');
    }
  },
  {
    id: 'B4', title: '搜索过滤只保留型号数 ≥3 的品牌（小众品牌消失）',
    mutate: () => edit('js/recommend.js',
      'shown = entries.filter(function (e) { return e.searchText.indexOf(q) > -1; });',
      'shown = entries.filter(function (e) { return e.searchText.indexOf(q) > -1 && e.count >= 3; });', 'B4')
  },
  {
    id: 'B5', title: '价格从低到高反向排（升序变异为降序）',
    mutate: () => edit('js/recommend.js',
      'var pdir = state.sort === "priceAsc" ? 1 : -1;',
      'var pdir = state.sort === "priceAsc" ? -1 : 1;', 'B5')
  },
  {
    id: 'B6', title: '把华硕品牌改成华硕X（搜华硕首屏不再属于华硕系）',
    mutate: () => {
      const p = path.join(BASE, 'js/models-data.js');
      const s = fs.readFileSync(p, 'utf8');
      const n = (s.match(/brand: "华硕"/g) || []).length;
      if (!n) throw new Error('空注入：模型数据里找不到 brand: "华硕"');
      fs.writeFileSync(p, s.split('brand: "华硕"').join('brand: "华硕X"'), 'utf8');
      console.log('        [注入 B6] 靶: js/models-data.js | 改前: 「brand: "华硕"」 | 改后: 「brand: "华硕X"」 × ' + n);
    }
  },
  {
    id: 'B7', title: '关掉品牌提示行 HTML',
    mutate: () => edit('js/recommend.js',
      'var brandHint = brandQueryHintHtml(state.q);',
      'var brandHint = "";', 'B7')
  },
  {
    id: 'B8', title: '把 Apple 从「苹果」筛选入口的成员里删掉',
    mutate: () => edit('js/recommend.js',
      'members: ["苹果", "Apple"], kind: "synonym"',
      'members: ["苹果"], kind: "synonym"', 'B8')
  },
  {
    id: 'B9', title: '关掉 Apple ↔ 苹果 的搜索别名扩展',
    mutate: () => edit('js/recommend.js',
      '[["apple", "苹果"]].forEach(function (pair) {',
      '[].forEach(function (pair) {', 'B9')
  },
  {
    id: 'B10', title: '改兼容层 fitOf 一行（红线）',
    mutate: () => edit('js/recommend.js',
      'return COMPAT_MAP[it.id] || null;',
      'return COMPAT_MAP[it.id] || {};', 'B10')
  },
  {
    id: 'B11', title: '把默认排序选项的 value 改掉',
    mutate: () => edit('accessories.html',
      '<option value="default">按品类分组</option>',
      '<option value="priceAsc">按品类分组</option>', 'B11')
  },
  {
    id: 'B12', title: '把 DDR5 的主体品类从 ram+mobo 改成 mobo（无关搜索被改坏）',
    mutate: () => edit('js/recommend.js',
      '"ddr5": ["ram", "mobo"],',
      '"ddr5": ["mobo"],', 'B12')
  }
];

let pass = 0, fail = 0;
console.log('== 品牌体验闸注入自证（B1–B12）==');
for (const sc of SCENARIOS) {
  console.log('\n-- ' + sc.id + ' ' + sc.title + ' --');
  freshCopy();
  try {
    sc.mutate();
  } catch (e) {
    fail++;
    console.log('  FAIL ' + sc.id + ' 注入失败：' + e.message);
    continue;
  }
  const res = spawnSync(process.execPath, [path.join(BASE, 'tests/brand-ux.cjs'), '--root', BASE], {
    encoding: 'utf8', env: process.env, timeout: 180000
  });
  const out = (res.stdout || '') + (res.stderr || '');
  const hit = new RegExp('FAIL\\s+' + sc.id + '\\b').test(out);
  if (hit && res.status !== 0) {
    pass++;
    console.log('  PASS ' + sc.id + ' 注入后 brand-ux 打红 ' + sc.id + '（exit ' + res.status + '）');
  } else {
    fail++;
    console.log('  FAIL ' + sc.id + ' 注入后期望 FAIL ' + sc.id + ' 变红，没红（exit=' + res.status + '）');
    console.log(out.split(/\r?\n/).filter(l => /FAIL|结果：/.test(l)).slice(0, 8).join('\n'));
  }
}
try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (e) {}
console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
