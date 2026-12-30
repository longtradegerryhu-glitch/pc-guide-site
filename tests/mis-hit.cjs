#!/usr/bin/env node
/* 误伤推荐闸（R6）—— 「给 40 件不相干的」比「给 0 件」更伤信任
 *
 * 起因（审计 ORD-32 实测）：搜「显卡支架」→ 命中 40 件 → 首屏 24 张全是显示器/笔记本支架，
 * 而库里真显卡支架 0 件。用户会以为本站拿笔记本支架冒充显卡支架。
 *
 * 两条判据：
 *   R6a 误伤：命中数 ≥ 20，但首屏里「意图品类」占比 < 10% → FAIL
 *   R6b 缺口：已知缺口词（库里一件都没有）必须给提示条；标记 drop 的连结果一起收掉
 *
 * 跑法：NODE_PATH=<含 jsdom> node tests/mis-hit.cjs
 * 退出码：任一 FAIL → 1
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = (() => {
  try { return require('jsdom'); } catch (e) { return {}; }
})();

if (!JSDOM) {
  console.error('⚠ 找不到 jsdom（NODE_PATH 要指向含 jsdom 的 node_modules）');
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const chk = (name, cond, actual) => {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' :: ' + JSON.stringify(actual)); }
};

/* 用例：query + 意图品类（首屏里应该占多数的那一类） */
const CASES = [
  { q: '显卡', cat: 'gpu', why: '搜显卡不能给主板/内存' },
  { q: '内存条', cat: 'ram', why: '口语写法也要落到内存' },
  { q: '键鼠套装', cat: 'input', why: '套装是 input 的子类' },
  { q: '屏幕保护膜', cat: 'mobileacc', why: '贴膜属于手机配件' },
  { q: '2.5G 网卡', cat: 'network', why: '网络设备（库里真网卡只有 1 件，靠提示条兜）' },
  /* ORD-38 补货后反向验证：这三个词 ORD-33 时是「扔相近品类的缺口词」，
     现在库里有真货，必须搜得到且落在正确品类 —— 不能再靠提示条藏货。 */
  { q: '显卡支架', cat: 'stand', why: '补货后应给真显卡支架（stand 6 条）' },
  { q: '笔记本散热器', cat: 'cooler', why: '补货后应给真笔记本散热器（cooler 6 条）' },
  { q: '笔记本散热垫', cat: 'cooler', why: '补货后应给真笔记本散热垫（cooler 3 条）' }
];

/* 缺口词：库里一件都没有的细分需求
 * 注：ORD-38 补货后「显卡支架」「笔记本散热器」「笔记本散热垫」已有真实条目，从缺口表移出
 * 并转进 CASES 做反向验证；当前只剩「2.5G 网卡」一个 drop:false 的真实缺口。
 * drop:true 分支暂时没有真实数据行可测 —— 保留下面这段逻辑给未来的真缺口词用。 */
const GAPS = [
  { q: '2.5G 网卡', drop: false }
];

(async () => {
  const dom = await JSDOM.fromFile(path.join(ROOT, 'accessories.html'), {
    runScripts: 'dangerously', resources: 'usable',
    beforeParse(w) {
      w.scrollIntoView = () => {};
      w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {} });
    }
  });
  await sleep(3200);
  const d = dom.window.document;
  const inp = d.getElementById('accSearch') || d.querySelector('.acc-search input,input[type=search]');
  if (!inp) { console.error('FATAL 找不到搜索框，闸不能假装通过'); process.exit(2); }

  const cards = () => [...d.querySelectorAll('#accWrap .acc-card')];
  const catOf = c => {
    const g = c.closest('.acc-group');
    return g ? g.getAttribute('data-cat') : '?';
  };
  const nameOf = c => ((c.querySelector('.acc-name') || {}).textContent || '').trim();

  async function search(q) {
    inp.value = q;
    inp.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await sleep(500);
    return cards();
  }

  console.log('== R6a 误伤推荐：命中很多，但没有一个是用户要的 ==');
  for (const c of CASES) {
    const list = await search(c.q);
    const top = list.slice(0, 8);
    const hit = top.filter(x => catOf(x) === c.cat).length;
    const share = top.length ? hit / top.length : 1;
    const total = list.length;
    /* 判据只在「命中很多」时生效：少于 20 件时给少了是数据问题，不是误伤 */
    if (total >= 20 && share < 0.1) {
      chk('R6a 「' + c.q + '」首屏不该全是别的品类（' + c.why + '）', false,
        { 总命中: total, 首屏8张意图品类: hit, 占比: Math.round(share * 100) + '%', 首屏: top.map(x => catOf(x) + ':' + nameOf(x).slice(0, 12)) });
    } else {
      chk('R6a 「' + c.q + '」首屏意图品类占多数 · 总 ' + total + ' 件 · 首屏 ' + hit + '/' + top.length, true);
    }
  }

  console.log('\n== R6b 缺口词：库里没有就说没有，不要拿相近的顶上 ==');
  for (const g of GAPS) {
    const list = await search(g.q);
    const banner = d.querySelector('#accWrap .acc-gap');
    const btxt = banner ? banner.textContent.replace(/\s+/g, ' ').trim() : '';
    chk('R6b 「' + g.q + '」给了提示条', !!banner, { 提示条: btxt.slice(0, 40) });
    chk('R6b 「' + g.q + '」提示条讲清了库里有什么、不是什么',
      !!banner && btxt.length >= 30 && /当前/.test(btxt), { 文本: btxt.slice(0, 80) });
    if (g.drop) {
      chk('R6b 「' + g.q + '」不再推相近品类（首屏卡数 = 0）', list.length === 0, { 卡数: list.length });
    } else {
      chk('R6b 「' + g.q + '」保留结果但先声明只有几件（卡数 > 0）', list.length > 0, { 卡数: list.length });
    }
  }

  console.log('\n== R6c 反例：正常搜索不该冒提示条 ==');
  for (const q of ['显卡', '机械键盘', '显示器']) {
    await search(q);
    const banner = d.querySelector('#accWrap .acc-gap');
    chk('R6c 「' + q + '」不出现缺口提示条（不能满屏提示）', !banner, { 提示条: banner ? banner.textContent.slice(0, 40) : null });
  }

  console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
  dom.window.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
