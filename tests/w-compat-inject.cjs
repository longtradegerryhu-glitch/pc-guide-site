/* W 类闸 · 注入自证（ORD-33 任务 5 / PAIN-11）
 *
 * 跑法：node tests/w-compat-inject.cjs
 * 退出码：任一条注入没被抓到 → exit 1
 *
 * 三件套：
 *   恒真测试（R0）—— 干净副本必须 exit 0，判据不能自己红
 *   真阳性（I1–I7）—— 每条判据打坏后必须**是它自己**变红，不是「有 FAIL 就算」
 *   误报测试（I8）—— 数据不足的判据必须停在 SKIP，不许变成红；报出型不许冒充 FAIL
 *
 * 做法：仓库副本 → 注入一处 → 在副本里跑闸（WROOT 指向副本）→ 断言指定判据 FAIL。
 * 工作区一个字节都不碰。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const md5 = s => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);

const SRC = path.resolve(__dirname, '..');
const BASE = path.join(os.tmpdir(), 'pcguide-wcompat-inject-' + process.pid);

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name + (detail === undefined ? '' : ' → ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)))); }
  else { fail++; console.log('  FAIL ' + name + ' :: ' + JSON.stringify(detail)); }
};

const SKIP = new Set(['node_modules', '.git', '_test']);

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

function runGate(root) {
  const r = spawnSync(process.execPath, [path.join(root, 'tests', 'w-compat.cjs')], {
    cwd: root, encoding: 'utf8', timeout: 600000,
    env: Object.assign({}, process.env, {
      WROOT: root,
      NODE_PATH: process.env.NODE_PATH || 'C:/Users/Lenovo/.workbuddy/binaries/node/workspace/node_modules'
    })
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const reds = out => (out.match(/^\s+FAIL (W\d[a-z]?)/gm) || []).map(s => s.trim().split(' ')[1]);

console.log('== W 类闸注入自证 ==');

/* ---------- R0 恒真：干净副本必须全绿 ---------- */
{
  const root = path.join(BASE, 'clean');
  copyRepo(root);
  const { code, out } = runGate(root);
  const summary = (out.match(/结果：.*$/m) || [''])[0];
  ok('R0 [恒真] 干净副本不做任何改动 → exit 0', code === 0, summary || ('exit=' + code));
  ok('R0 [恒真] 干净副本的 SKIP 只有 W8（数据不足），不是一堆判据空转',
    (out.match(/SKIP (W\d[a-z]?)/g) || []).length === 1 && /SKIP W8/.test(out),
    (out.match(/SKIP W\d[a-z]?/g) || []));
}

/* ---------- I1 W3a 真阳性：方案点名了库里没有的 CPU ---------- */
{
  const root = path.join(BASE, 'w3a');
  copyRepo(root);
  edit(root, 'js/data.js', '["CPU", "AMD R5 8500G（核显）"', '["CPU", "AMD R5 9999X（核显）"', 'W3a');
  const { out } = runGate(root);
  ok('I1 W3a 把 CPU 行改成库里没有的型号 → 只有 W3a 红',
    reds(out).includes('W3a') && reds(out).every(id => id === 'W3a'), reds(out));
}

/* ---------- I2 W3b 真阳性：CPU 与主板插槽凑不出任何一对 ---------- */
{
  const root = path.join(BASE, 'w3b');
  copyRepo(root);
  edit(root, 'js/data.js', '["主板", "H610M / B650M"', '["主板", "X670E"', 'W3b');
  const { out } = runGate(root);
  ok('I2 W3b 把 t4500 主板换成 AM5（CPU 只有 LGA1700/AM4）→ W3b 红',
    reds(out).includes('W3b'), reds(out));
}

/* ---------- I3 W4a 真阳性：内存代际越出主板 ---------- */
{
  const root = path.join(BASE, 'w4a');
  copyRepo(root);
  edit(root, 'js/data.js', '["内存", "DDR5 16G（8G×2）"', '["内存", "DDR4 16G（8G×2）"', 'W4a');
  const { out } = runGate(root);
  ok('I3 W4a 把 t3000 内存改成 DDR4（主板 A620M 是 DDR5）→ W4a 红',
    reds(out).includes('W4a'), reds(out));
}

/* ---------- I4 W5a 真阳性：手机壳品牌与主体不符 ---------- */
{
  const root = path.join(BASE, 'w5a');
  copyRepo(root);
  edit(root, 'js/data.js', '["手机壳", "绿联 防撑保护壳"', '["手机壳", "苹果 iPhone 17 官方硅胶保护壳"', 'W5a');
  const { out } = runGate(root);
  ok('I4 W5a 给小米/一加/iQOO 主体配 iPhone 专用壳 → W5a 红',
    reds(out).includes('W5a'), reds(out));
}

/* ---------- I5 W6a 真阳性：非笔记本形态却给了笔记本支架行 ---------- */
{
  const root = path.join(BASE, 'w6a');
  copyRepo(root);
  edit(root, 'js/data.js',
    'price: [4500, 7500], personas: ["student", "office", "mobile"], uses: ["office", "portable"], form: ["laptop", "both"],',
    'price: [4500, 7500], personas: ["student", "office", "mobile"], uses: ["office", "portable"], form: ["desktop", "both"],', 'W6a');
  const { out } = runGate(root);
  ok('I5 W6a 把 lt_light 的形态去掉 laptop（行里还留着「笔记本支架」）→ W6a 红',
    reds(out).includes('W6a'), reds(out));
}

/* ---------- I6 W7a 真阳性：错字必须能被抓回来 ---------- */
{
  const root = path.join(BASE, 'w7a');
  copyRepo(root);
  edit(root, 'js/data.js',
    '["充电器", "绿联 氮化镓 100W", "¥200-280", "100W 氮化镓能兼顾手机与笔记本，出差一个头就够"]',
    '["充电器", "绿联 氮化锡 100W", "¥200-280", "100W 氮化锡能兼顾手机与笔记本，出差一个头就够"]', 'W7a');
  const { out } = runGate(root);
  ok('I6 W7a 把「氮化镓」改回「氮化锡」→ W7a 红（判据不是死的）',
    reds(out).includes('W7a'), reds(out));
}

/* ---------- I7 W7b 真阳性：充电器行没写瓦数 ---------- */
{
  const root = path.join(BASE, 'w7b');
  copyRepo(root);
  edit(root, 'js/data.js', '["充电器", "45W 快充头"', '["充电器", "快充头"', 'W7b');
  const { out } = runGate(root);
  ok('I7 W7b 把「45W 快充头」的瓦数抹掉 → W7b 红',
    reds(out).includes('W7b'), reds(out));
}

/* ---------- I8 误报测试：数据不足必须停在 SKIP，不许变成红 ---------- */
{
  const root = path.join(BASE, 'w8');
  copyRepo(root);
  /* 把唯一有 TDP 的中低端卡 t4500 那行换成有 TDP 的卡，也仍然凑不出可算组合；
     这里换个打法：把显卡的 specs TDP 全抹掉 → W8 只能更没数据，必须仍是 SKIP。 */
  const p = path.join(root, 'js/models-data.js');
  let s = fs.readFileSync(p, 'utf8');
  const before = s;
  s = s.replace(/;(\d{2,4})\s*W(?=[";])/g, '');
  if (s === before) throw new Error('W8 注入没改动任何字节');
  fs.writeFileSync(p, s, 'utf8');
  const { code, out } = runGate(root);
  ok('I8 [误报] 把显卡 specs 里的 TDP 全抹掉 → W8 仍是 SKIP，不许变成红',
    /SKIP W8/.test(out) && !reds(out).includes('W8'), { exit: code, red: reds(out) });
}

console.log('\n结果：注入自证 PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
