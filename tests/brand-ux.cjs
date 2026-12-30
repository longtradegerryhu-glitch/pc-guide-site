#!/usr/bin/env node
/* 品牌筛选体验闸（ORD-40）—— 能打字、能排序、搜品牌名优先
 *
 * 起因（甲方原话）：配件与榜单把所有品牌全部列出太庞杂，要「快速找到想要的品牌的相关产品的价格」。
 * 实测病根不是品牌多，而是「找的那一步没做好」：折叠/过滤逻辑写了，但页面上没有搜索框；
 * 折叠区平铺 218 个；排序没有价格；搜品牌名被同品类挤掉；Apple/苹果、华硕/ROG 两个入口漏一半。
 *
 * 判据 B1–B12：
 *   B1  品牌区存在可聚焦的搜索框（#accBrandSearch）
 *   B2  输入「key」→ Keychron；输入「华硕」→ 华硕与 ROG
 *   B3  「更多品牌」展开后任一容器连续平铺的品牌按钮 ≤ 30 个（原 218 个会 FAIL）
 *   B4  130 个只有 1-2 款的小众品牌仍可搜到（Keychron / 阿米洛 / 双飞燕）
 *   B5  排序含价格升降；选「华硕」+「价格从低到高」首张卡是华硕系最便宜的
 *   B6  搜「华硕」→ 首屏 8 张里属于华硕系（华硕/ROG）的 ≥ 6 张
 *   B7  搜「华硕」→ 结果区顶部提示行含「共 36 款」与最低价、最高价
 *   B8  点「苹果」筛选入口 → 结果条数 = Apple(21)+苹果(15) 合并后的数量
 *   B9  搜「苹果」命中数 ≥ 搜「Apple」；双向别名生效
 *   B10 兼容判定层零改动（ecoOfBrand / fitOf / COMPAT_MAP 相对 HEAD 与基准哈希）
 *   B11 未搜索时「按品类分组」仍是默认排序
 *   B12 反向对照：搜「DDR5」「M.2」「内存」首屏品类分布与 HEAD 基线一致
 *
 * 跑法：NODE_PATH=<含 jsdom> node tests/brand-ux.cjs [--root <站点目录>]
 * 退出码：任一 FAIL → 1
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { JSDOM } = (() => {
  try { return require('jsdom'); } catch (e) { return {}; }
})();

if (!JSDOM) {
  console.error('⚠ 找不到 jsdom（NODE_PATH 要指向含 jsdom 的 node_modules）');
  process.exit(2);
}

let ROOT = path.resolve(__dirname, '..');
const rootArg = process.argv.indexOf('--root');
if (rootArg > -1 && process.argv[rootArg + 1]) ROOT = path.resolve(process.argv[rootArg + 1]);

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const chk = (name, cond, actual) => {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' :: ' + JSON.stringify(actual)); }
};

const COMPAT_BLOCK_SHA256 = '3ad67e444def55678f59268b56547497af7251e249bb51760a5d11bba85c7561';

/* HEAD 基线（ORD-38 收口后实测）：这三个词的首屏 8 张品类分布 */
const B12_BASE = {
  'DDR5': { ram: 8 },
  'M.2': { ssd: 8 },
  '内存': { ram: 8 }
};

(async () => {
  const dom = await JSDOM.fromFile(path.join(ROOT, 'accessories.html'), {
    runScripts: 'dangerously', resources: 'usable',
    beforeParse(w) {
      w.scrollIntoView = () => {};
      w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {} });
    }
  });
  await sleep(3200);
  const win = dom.window;
  const d = win.document;

  const main = d.getElementById('accSearch');
  const brandInp = d.getElementById('accBrandSearch');
  const brandRow = d.getElementById('accBrands');
  const sortSel = d.getElementById('accSort');
  const details = d.getElementById('accFilters');
  if (details) details.open = true;

  const cards = () => [...d.querySelectorAll('#accWrap .acc-card')];
  const catOf = c => {
    const g = c.closest('.acc-group');
    return g ? g.getAttribute('data-cat') : '?';
  };
  const modelOf = c => ((c.querySelector('.acc-model') || {}).textContent || '').trim();
  const brandOf = c => {
    const m = modelOf(c);
    if (!m) return '';
    if (m.indexOf('华硕 ') === 0) return '华硕';
    if (m.indexOf('ROG ') === 0) return 'ROG';
    if (m.indexOf('Apple ') === 0) return 'Apple';
    if (m.indexOf('苹果 ') === 0) return '苹果';
    return m.split(' ')[0];
  };
  const priceLoOf = c => {
    const t = ((c.querySelector('.acc-price') || {}).textContent || '');
    const m = t.match(/¥\s*(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  };
  const chipTexts = () => [...brandRow.querySelectorAll('.chip')].map(x => x.textContent.trim());

  async function mainSearch(q) {
    main.value = q;
    main.dispatchEvent(new win.Event('input', { bubbles: true }));
    await sleep(500);
    return cards();
  }
  async function brandSearch(q) {
    if (!brandInp) return [];
    brandInp.value = q;
    brandInp.dispatchEvent(new win.Event('input', { bubbles: true }));
    await sleep(120);
    return chipTexts();
  }

  const M = win.PC_MODELS || {};
  const allItems = [];
  Object.keys(M).forEach(cat => (M[cat] || []).forEach(it => allItems.push({ cat: cat, it: it })));
  const brandSet = new Set(allItems.map(x => x.it.brand).filter(Boolean));

  /* ---------------- B1 品牌搜索框存在且可聚焦 ---------------- */
  console.log('== B1 品牌搜索框 ==');
  let focusOk = false;
  if (brandInp && typeof brandInp.focus === 'function') {
    brandInp.focus();
    focusOk = d.activeElement === brandInp;
  }
  chk('B1 品牌区存在可聚焦的搜索框（#accBrandSearch）',
    !!brandInp && brandInp.tagName === 'INPUT' && !brandInp.disabled && focusOk,
    { 存在: !!brandInp, tag: brandInp && brandInp.tagName, 可聚焦: focusOk });

  /* ---------------- B2 搜索过滤 ---------------- */
  console.log('\n== B2 品牌搜索框过滤 ==');
  let t = await brandSearch('key');
  chk('B2 输入「key」→ 命中 Keychron',
    t.some(x => /keychron/i.test(x)), { 命中按钮: t });
  t = await brandSearch('华硕');
  const hasAsus = t.some(x => x.indexOf('华硕') > -1);
  const hasRog = t.some(x => /ROG/i.test(x));
  chk('B2 输入「华硕」→ 出现华硕与 ROG', hasAsus && hasRog, { 命中按钮: t });
  await brandSearch('');

  /* ---------------- B3 更多品牌不再平铺 ---------------- */
  console.log('\n== B3 更多品牌展开后的分组结构 ==');
  const moreBtn = d.getElementById('accBrandMore');
  if (moreBtn) { moreBtn.click(); await sleep(150); }
  const restBox = brandRow.querySelector('.acc-brand-rest');
  const restChips = restBox ? [...restBox.querySelectorAll('.chip')] : [];
  let maxFlat = 0, maxWhere = '';
  brandRow.querySelectorAll('*').forEach(el => {
    const direct = [...el.children].filter(x => x.classList && x.classList.contains('chip')).length;
    if (direct > maxFlat) { maxFlat = direct; maxWhere = el.className; }
  });
  const letterGroups = restBox ? [...restBox.querySelectorAll('.acc-brand-letter')] : [];
  chk('B3 「更多品牌」展开后任一容器连续平铺按钮 ≤ 30（原 218 个会 FAIL）',
    !!restBox && restChips.length >= 100 && maxFlat <= 30,
    { 展开后品牌数: restChips.length, 单容器最多连续按钮: maxFlat, 位置: maxWhere, 首字母分组数: letterGroups.length });
  chk('B3 折叠区按首字母分组（每组独立容器 + 字母小标题）',
    letterGroups.length >= 10 && letterGroups.every(g => !!g.querySelector('.acc-brand-letter-head')),
    { 分组数: letterGroups.length, 字母: letterGroups.map(g => g.getAttribute('data-letter')).join('') });
  if (moreBtn && d.getElementById('accBrandMore')) {
    const b2 = d.getElementById('accBrandMore');
    if (b2.textContent.indexOf('收起') > -1) { b2.click(); await sleep(150); }
  }

  /* ---------------- B4 小众品牌仍搜得到 ---------------- */
  console.log('\n== B4 1-2 款的小众品牌仍可通过搜索框搜到 ==');
  for (const tiny of ['Keychron', '阿米洛', '双飞燕']) {
    const hit = await brandSearch(tiny);
    const ok = hit.some(x => x.toLowerCase().indexOf(tiny.toLowerCase()) > -1);
    chk('B4 搜「' + tiny + '」→ 品牌按钮出现', ok, { 命中按钮: hit });
  }
  await brandSearch('');

  /* ---------------- B5 价格排序 + 品牌筛选叠加 ---------------- */
  console.log('\n== B5 价格从低到高 / 从高到低 ==');
  const optVals = [...sortSel.options].map(o => o.value);
  const optText = [...sortSel.options].map(o => o.textContent);
  chk('B5 排序下拉含「价格从低到高」与「价格从高到低」',
    optVals.indexOf('priceAsc') > -1 && optVals.indexOf('priceDesc') > -1 &&
    optText.some(x => x.indexOf('价格从低到高') > -1) && optText.some(x => x.indexOf('价格从高到低') > -1),
    { 选项: optText });

  const asusChip = brandRow.querySelector('.chip[data-id="华硕"]');
  if (asusChip) { asusChip.click(); await sleep(180); }
  sortSel.value = 'priceAsc';
  sortSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(300);
  const ascCards = cards();
  const asusItems = allItems.filter(x => x.it.brand === '华硕' || x.it.brand === 'ROG').map(x => x.it);
  const minLo = Math.min.apply(null, asusItems.map(it => it.price[0]));
  const firstLo = ascCards.length ? priceLoOf(ascCards[0]) : null;
  const firstBrand = ascCards.length ? brandOf(ascCards[0]) : '';
  let sortedOk = true;
  for (let i = 1; i < Math.min(ascCards.length, 24); i++) {
    if (priceLoOf(ascCards[i]) < priceLoOf(ascCards[i - 1])) { sortedOk = false; break; }
  }
  chk('B5 选「华硕」+「价格从低到高」→ 首张卡是华硕系最便宜的那款',
    firstLo === minLo && (firstBrand === '华硕' || firstBrand === 'ROG') && sortedOk,
    { 期望最低下限: minLo, 首张卡: ascCards.length ? ((ascCards[0].querySelector('.acc-name') || {}).textContent || '') + ' / ' + firstBrand + ' / ¥' + firstLo : null, 前24张有序: sortedOk });

  // 从高到低也验证一次首张卡是价格下限最高的
  sortSel.value = 'priceDesc';
  sortSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(300);
  const descCards = cards();
  const maxLo = Math.max.apply(null, asusItems.map(it => it.price[0]));
  chk('B5 选「华硕」+「价格从高到低」→ 首张卡是华硕系价格下限最高的那款',
    descCards.length > 0 && priceLoOf(descCards[0]) === maxLo,
    { 期望最高下限: maxLo, 实测: descCards.length ? priceLoOf(descCards[0]) : null });

  // 复位：全部品牌 + 默认排序
  const allChip1 = brandRow.querySelector('.chip[data-id="all"]');
  if (allChip1) { allChip1.click(); await sleep(160); }
  sortSel.value = 'default';
  sortSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(220);

  /* ---------------- B6 搜品牌名时该品牌优先 ---------------- */
  console.log('\n== B6 搜「华硕」首屏品牌占比 ==');
  const asusRes = await mainSearch('华硕');
  const top8 = asusRes.slice(0, 8);
  const asusInTop = top8.filter(c => brandOf(c) === '华硕' || brandOf(c) === 'ROG').length;
  chk('B6 搜「华硕」→ 首屏 8 张里属于华硕系（华硕/ROG）的 ≥ 6 张',
    asusInTop >= 6,
    { 总命中: asusRes.length, 首屏: asusInTop + '/' + top8.length, 首屏品牌: top8.map(brandOf) });

  /* ---------------- B7 品牌提示行 ---------------- */
  console.log('\n== B7 搜品牌名结果区顶部提示行 ==');
  const hint = d.querySelector('#accWrap .acc-brand-hint');
  const hintTxt = hint ? hint.textContent.replace(/\s+/g, ' ').trim() : '';
  const asusAll = allItems.filter(x => x.it.brand === '华硕' || x.it.brand === 'ROG').map(x => x.it);
  const allMin = Math.min.apply(null, asusAll.map(it => it.price[0]));
  const allMax = Math.max.apply(null, asusAll.map(it => it.price[1]));
  chk('B7 搜「华硕」→ 提示行含「共 36 款」与最低价、最高价',
    !!hint && hintTxt.indexOf('共 36 款') > -1 &&
    hintTxt.indexOf('最低 ¥' + allMin) > -1 && hintTxt.indexOf('最高 ¥' + allMax) > -1 &&
    hintTxt.indexOf('查看全部') > -1,
    { 提示行: hintTxt, 期望最低: allMin, 期望最高: allMax });

  /* ---------------- B8 苹果筛选合并入口 ---------------- */
  console.log('\n== B8 「苹果」筛选入口合并 Apple + 苹果 ==');
  await mainSearch('');
  const appleChip = brandRow.querySelector('.chip[data-id="苹果"]');
  if (appleChip) { appleChip.click(); await sleep(300); }
  const appleCards = cards();
  const appleRaw = allItems.filter(x => x.it.brand === '苹果' || x.it.brand === 'Apple').length;
  const appleBrands = [...new Set(appleCards.map(brandOf))].sort();
  chk('B8 点「苹果」筛选入口 → 结果条数 = Apple(21)+苹果(15) 合并后的数量',
    !!appleChip && appleCards.length === appleRaw &&
    appleBrands.every(b => b === '苹果' || b === 'Apple') && appleBrands.length === 2,
    { 卡片数: appleCards.length, 原始条目数: appleRaw, 覆盖品牌: appleBrands, 入口文本: appleChip && appleChip.textContent.trim() });
  const allChip2 = brandRow.querySelector('.chip[data-id="all"]');
  if (allChip2) { allChip2.click(); await sleep(160); }

  /* ---------------- B9 搜索层别名双向生效 ---------------- */
  console.log('\n== B9 搜「苹果」/「Apple」别名 ==');
  const cnRes = await mainSearch('苹果');
  const cnHasAppleBrand = cnRes.some(c => brandOf(c) === 'Apple');
  const enRes = await mainSearch('Apple');
  const enHasCnBrand = enRes.some(c => brandOf(c) === '苹果');
  /* 别名生效的强判据：苹果品牌里有 4 条本身不带 Apple 字样的条目
     （20W 充电器 / MagSafe 移动电源 / AirPods Pro 3 / AirPods Max 2），
     不靠别名搜「Apple」根本搜不到它们。 */
  const enNames = enRes.map(c => ((c.querySelector('.acc-name') || {}).textContent || '').trim());
  const hiddenCnNames = allItems.filter(x => x.it.brand === '苹果' && !/apple/i.test(JSON.stringify(x.it)))
    .map(x => x.it.name);
  const aliasBrings = hiddenCnNames.length > 0 && hiddenCnNames.some(n => enNames.indexOf(n) > -1);
  chk('B9 搜「苹果」命中数 ≥ 搜「Apple」，且双向别名生效（苹果带出 Apple，Apple 带出不带 Apple 字样的苹果条目）',
    cnRes.length >= enRes.length && cnRes.length >= 36 && cnHasAppleBrand && enHasCnBrand && aliasBrings,
    { 搜苹果: cnRes.length, 搜Apple: enRes.length, 苹果命中含Apple品牌: cnHasAppleBrand, Apple命中含苹果品牌: enHasCnBrand,
      不带Apple字样的苹果条目被带出: aliasBrings, 语料: hiddenCnNames });

  /* ---------------- B10 兼容判定层零改动 ---------------- */
  console.log('\n== B10 兼容/生态判定层未改动（红线） ==');
  const recPath = path.join(ROOT, 'js/recommend.js');
  const recSrc = fs.readFileSync(recPath, 'utf8');
  const blockA = recSrc.indexOf('  var COMPAT_MAP =');
  const blockB = recSrc.indexOf('  var ECO_LABEL =');
  let blockHash = '';
  if (blockA > -1 && blockB > blockA) {
    const clean = recSrc.slice(blockA, blockB)
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
    blockHash = crypto.createHash('sha256').update(clean).digest('hex');
  }
  chk('B10 ecoOfBrand / fitOf / COMPAT_MAP 代码块与基线哈希一致（零改动）',
    blockHash === COMPAT_BLOCK_SHA256,
    { 实测: blockHash.slice(0, 16), 基线: COMPAT_BLOCK_SHA256.slice(0, 16) });

  // 再用 git 取 HEAD 版本比对兼容层代码块（先剥注释再比：注释里提到函数名不算改动）
  let headSame = true, headInfo = '';
  try {
    const gitExe = fs.existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
    const headSrc = execFileSync(gitExe, ['show', 'HEAD:js/recommend.js'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const hA = headSrc.indexOf('  var COMPAT_MAP =');
    const hB = headSrc.indexOf('  var ECO_LABEL =');
    if (hA > -1 && hB > hA) {
      const headClean = headSrc.slice(hA, hB)
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
      const curClean = recSrc.slice(blockA, blockB)
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
      headSame = headClean === curClean;
      headInfo = headSame ? '一致' : '不一致';
    } else { headInfo = 'HEAD 里未定位到代码块'; }
  } catch (e) { headInfo = '无 git 环境，跳过 HEAD 比对（仍由基准哈希把关）'; }
  chk('B10 兼容层三处相对 HEAD 零改动（git 取 HEAD 剥注释后比对）',
    headSame,
    { 结果: headInfo });

  /* ---------------- B11 默认排序仍是按品类分组 ---------------- */
  console.log('\n== B11 未搜索时默认排序 ==');
  await mainSearch('');
  const allChip3 = brandRow.querySelector('.chip[data-id="all"]');
  if (allChip3) { allChip3.click(); await sleep(160); }
  sortSel.value = 'default';
  sortSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(300);
  const defGroups = [...d.querySelectorAll('#accWrap .acc-group')];
  const defCats = defGroups.map(g => g.getAttribute('data-cat'));
  chk('B11 未搜索时「按品类分组」仍是默认排序（没有被新排序顶掉）',
    sortSel.value === 'default' && [...sortSel.options][0].value === 'default' &&
    defGroups.length >= 2 && defCats.indexOf('all') === -1,
    { 当前排序: sortSel.value, 分组数: defGroups.length, 分组: defCats.slice(0, 6) });

  /* ---------------- B12 反向对照：无关搜索不变 ---------------- */
  console.log('\n== B12 反向对照：DDR5 / M.2 / 内存 首屏分布与 HEAD 基线一致 ==');
  for (const q of ['DDR5', 'M.2', '内存']) {
    const res = await mainSearch(q);
    const dist = {};
    res.slice(0, 8).forEach(c => { const k = catOf(c); dist[k] = (dist[k] || 0) + 1; });
    const expect = B12_BASE[q];
    const same = JSON.stringify(Object.keys(dist).sort().map(k => [k, dist[k]])) ===
      JSON.stringify(Object.keys(expect).sort().map(k => [k, expect[k]]));
    chk('B12 搜「' + q + '」首屏 8 张品类分布与 HEAD 基线一致',
      same, { 实测: dist, 基线: expect, 总命中: res.length });
  }

  console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
  win.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
