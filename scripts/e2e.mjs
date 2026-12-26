// CircleGroove 浏览器端到端测试（Playwright + 无头 Chromium/SwiftShader）— v0.9 起不需要任何后端
// 用法：先 `npm run preview`（http://127.0.0.1:4178/）或设 CG_URL 指向线上站点，再 `node scripts/e2e.mjs`
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// playwright-core 的查找顺序：项目依赖 → PLAYWRIGHT_PATH 环境变量 → 本机默认（DSH 桌面端自带）
function loadPlaywright() {
  const candidates = ['playwright-core'];
  if (process.env.PLAYWRIGHT_PATH) candidates.push(process.env.PLAYWRIGHT_PATH);
  candidates.push('C:/Users/ZhuanZ1/.dsh/profiles/desktop/node_modules/playwright-core');
  for (const c of candidates) {
    try { return require(c); } catch { /* try next */ }
  }
  console.error('找不到 playwright-core：运行 `npm i -D playwright-core && npx playwright install chromium`，或用 PLAYWRIGHT_PATH 指定位置');
  process.exit(2);
}
const { chromium } = loadPlaywright();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });

const URL = process.env.CG_URL || 'http://127.0.0.1:4178/';
// 浏览器可执行文件：CG_CHROME 环境变量；未设置时先用本机默认，不存在则交给 Playwright 自己找
const exeEnv = process.env.CG_CHROME || 'C:/Users/ZhuanZ1/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';
const exe = fs.existsSync(exeEnv) ? exeEnv : undefined;

const results = [];
const errors = [];
function ok(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  ...(exe ? { executablePath: exe } : {}), headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
const shot = async (name) => page.screenshot({ path: path.join(shots, name) });

const S = () => page.evaluate(() => {
  const c = window.__CG__;
  const s = c.store.state;
  return {
    bpm: s.bpm, spacing: s.spacing, discs: s.discs.length, active: s.activeDiscId, sel: s.selectedTrackId,
    follow: s.followPlayhead, soundOn: s.soundOn, canUndo: c.store.canUndo, canRedo: c.store.canRedo,
  };
});
const pauseAndRewind = () => page.evaluate(() => { const e = window.__CG__.engine; e.pause(); e.rewind(); });
const setBpm = (v) => page.evaluate((val) => {
  const el = document.getElementById('bpm-input');
  el.value = String(val); el.dispatchEvent(new Event('change', { bubbles: true }));
}, v);

try {
  // ── 1. 初始加载 ──
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForSelector('canvas[data-testid="stage"]', { timeout: 15000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('canvas[data-testid="stage"]', { timeout: 15000 });
  await page.waitForTimeout(1500);

  let s = await S();
  ok('初始工程：4 段 / 默认 HOUSE / 120 BPM / 默认跟随播放头', s.discs === 4 && s.active === 'd-house' && s.bpm === 120 && s.follow === true, JSON.stringify(s));
  const mem = await page.evaluate(() => { const r = window.__CG__.scene.renderer.info.memory; return { geometries: r.geometries, textures: r.textures }; });
  ok('WebGL 场景已建立（几何体已上传）', mem.geometries > 8, JSON.stringify(mem));
  const statusText = await page.locator('#statusbar').innerText();
  ok('状态栏显示：播放段 1/4 · HOUSE · 一轮 7.00s · 编辑视图', /1\/4/.test(statusText) && /HOUSE/.test(statusText) && /7\.00s/.test(statusText) && /编辑视图 · 单盘/.test(statusText), statusText.replace(/\s+/g, ' ').slice(0, 120));
  const v0 = await page.evaluate(() => { const c = window.__CG__.scene; return { view: c.debugView(), house: c.debugDisc('d-house'), trap: c.debugDisc('d-trap'), amen: c.debugDisc('d-amen') }; });
  ok('初始 = 编辑视图：只显示当前盘 HOUSE，其它盘隐藏，镜头拉近到单盘距离', v0.view.mode === 'edit' && v0.house.visible && !v0.trap.visible && !v0.amen.visible && Math.abs(v0.view.dist - 7.6) < 0.4, JSON.stringify(v0.view));
  ok('功能环 = 可见音轨数（HOUSE 3 条轨 → 3 个功能环；没有装饰环/骨架）', v0.house.rings === 3, JSON.stringify(v0.house));
  await shot('01-initial.png');

  // ── 2. 播放 ──
  await page.click('#btn-play');
  await page.waitForTimeout(1300);
  let p = await page.evaluate(() => { const c = window.__CG__; return { playing: c.engine.playing, t: c.engine.time, ctx: c.engine.ctxState }; });
  ok('点播放：AudioContext 运行、时钟前进', p.playing && p.t > 0.8 && p.ctx === 'running', JSON.stringify(p));
  await shot('02-playing.png');
  const t1 = p.t;
  await page.waitForTimeout(500);
  const t2 = await page.evaluate(() => window.__CG__.engine.time);
  ok('时钟持续推进（主时钟来自 AudioContext）', t2 > t1 + 0.3, `${t1.toFixed(2)} → ${t2.toFixed(2)}`);
  await page.click('#btn-play');
  await page.waitForTimeout(200);
  const tPauseA = await page.evaluate(() => window.__CG__.engine.time);
  await page.waitForTimeout(450);
  p = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, t: window.__CG__.engine.time }));
  ok('暂停后时钟冻结', !p.playing && Math.abs(p.t - tPauseA) < 1e-6, `${tPauseA.toFixed(3)} vs ${p.t.toFixed(3)}`);

  // 播放期间「跟随播放头」会在 2.0s 处自动把当前盘切到 REGGAETON（预期行为）；拖点前先切回 HOUSE 编辑
  await page.evaluate(() => window.__CG__.store.setActiveDisc('d-house'));
  await page.waitForTimeout(950);

  // ── 3. 拖顶点（step 4 → 6）──
  const before = await page.evaluate(() => window.__CG__.scene.debugPoints('d-house', 'd-house-t0'));
  const from = await page.evaluate(() => window.__CG__.scene.debugVertexScreen('d-house', 'd-house-t0', 1));
  const to = await page.evaluate(() => window.__CG__.scene.debugStepScreen('d-house', 6, 0.97));
  ok('顶点与目标位置可投影到屏幕', !!from && !!to && before.length === 4 && before[1].step === 4, JSON.stringify({ from, to }));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) {
    await page.mouse.move(from.x + ((to.x - from.x) * k) / 8, from.y + ((to.y - from.y) * k) / 8);
    await page.waitForTimeout(15);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
  let pts = await page.evaluate(() => window.__CG__.scene.debugPoints('d-house', 'd-house-t0'));
  ok('拖动顶点：出现时机从 step 4 改到 step 6（移动，不是新增）', pts.length === 4 && pts.some((q) => q.step === 6) && !pts.some((q) => q.step === 4), JSON.stringify(pts));
  await shot('03-after-drag.png');

  // ── 4. 撤销 / 重做 ──
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  pts = await page.evaluate(() => window.__CG__.scene.debugPoints('d-house', 'd-house-t0'));
  ok('Ctrl+Z 撤销：回到 4 个顶点、step 4 回归', pts.length === 4 && pts.some((q) => q.step === 4) && !pts.some((q) => q.step === 6), JSON.stringify(pts));
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(200);
  pts = await page.evaluate(() => window.__CG__.scene.debugPoints('d-house', 'd-house-t0'));
  ok('Ctrl+Y 重做：step 6 回来', pts.length === 4 && pts.some((q) => q.step === 6), JSON.stringify(pts));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(150);

  // ── 5. 编辑视图切盘：点左侧列表 → 立即切到 TRAP（无等待），只显示 TRAP ──
  await page.click('.disc-item[data-id="d-trap"]');
  await page.waitForTimeout(60);
  const after = await page.evaluate(() => { const c = window.__CG__; return { active: c.store.state.activeDiscId, view: c.scene.debugView(), trap: c.scene.debugDisc('d-trap'), house: c.scene.debugDisc('d-house') }; });
  ok('点左侧列表切盘：第一次点击就切到 d-trap，立即生效（target.y = -0.65、镜头=编辑距离）', after.active === 'd-trap' && Math.abs(after.view.targetY + 0.65) < 0.03 && after.view.mode === 'edit' && Math.abs(after.view.dist - 7.6) < 0.4, JSON.stringify(after.view));
  ok('编辑视图只显示 TRAP（HOUSE 隐藏），功能环数 = TRAP 可见音轨数（3）', after.trap.visible && !after.house.visible && after.trap.rings === 3, JSON.stringify({ trap: after.trap, house: after.house }));
  ok('左列表高亮同步为 TRAP', (await page.locator('#panel-left .disc-item.active .disc-name').innerText()) === 'TRAP');
  await shot('04-switched-trap.png');
  const uiColor = await page.evaluate(() => ({ swatches: document.querySelectorAll('#panel-left .swatch, #panel-right .swatch').length, hasLabel: /圆盘颜色|轨道颜色/.test(document.getElementById('panel-left').innerText + document.getElementById('panel-right').innerText) }));
  ok('调色 UI 已删除：左右面板没有调色块，也没有“圆盘颜色 / 轨道颜色”字样', uiColor.swatches === 0 && uiColor.hasLabel === false, JSON.stringify(uiColor));

  // ── 6. 形状库：点击五边形 → 第一次点击就加轨、选中、面板同步 ──
  const tr0 = await page.evaluate(() => window.__CG__.store.activeDisc.tracks.length);
  await page.click('.shape-card[data-id="pentagon"]');
  await page.waitForTimeout(300);
  const sh = await page.evaluate(() => {
    const c = window.__CG__; const d = c.store.activeDisc; const t = d.tracks[d.tracks.length - 1];
    const activeTrackName = document.querySelector('#panel-right .track-item.active .disc-name')?.textContent ?? '';
    const propHeading = document.querySelector('#panel-right .card:nth-of-type(2) h2')?.textContent ?? '';
    return { n: d.tracks.length, name: t.name, steps: t.points.map((p) => p.step), levels: t.points.map((p) => p.level), selected: c.store.state.selectedTrackId === t.id, activeTrackName, propHeading };
  });
  ok('点击五边形：当前盘多一条 5 顶点音轨（正五边形，小数步）', sh.n === tr0 + 1 && sh.steps.length === 5 && Math.abs(sh.steps[1] - 3.2) < 1e-9, JSON.stringify(sh.steps));
  ok('第一次点击后：新轨即被选中，右侧“轨道属性”同步显示五边形', sh.selected && sh.activeTrackName === '五边形' && /五边形/.test(sh.propHeading), JSON.stringify({ activeTrackName: sh.activeTrackName, propHeading: sh.propHeading }));

  // ── 6b. 音色试听 / 边数 / 整体旋转 / 自定义形状 / 重叠命中 / 线段对径 ──
  await page.evaluate(() => {
    const e = window.__CG__.engine;
    window.__trigLog = [];
    if (!e.__wrapped) {
      const o = e.trigger.bind(e);
      e.trigger = (v, l, f) => { window.__trigLog.push({ v, t: Number(e.time.toFixed(3)), l: Number(l.toFixed(3)), f: !!f }); return o(v, l, f); };
      e.__wrapped = true;
    }
    window.__trigLog.length = 0;
  });
  await page.selectOption('select[data-action="track-voice"]', 'tom');
  await page.waitForTimeout(250);
  const voiceLog = await page.evaluate(() => ({ log: window.__trigLog.slice(), voice: window.__CG__.store.activeTrack.voice, playing: window.__CG__.engine.playing }));
  ok('换音色立即以新音色试听一次（不启动播放、不改播放状态）', voiceLog.log.some((x) => x.v === 'tom' && x.f) && voiceLog.voice === 'tom' && !voiceLog.playing, JSON.stringify(voiceLog.log));
  const vc1 = await page.evaluate(() => ({ voice: window.__CG__.store.activeTrack.voice, color: window.__CG__.store.activeTrack.color }));
  ok('换音色 → 颜色跟随音色（tom = #c084fc）', vc1.voice === 'tom' && vc1.color === '#c084fc', JSON.stringify(vc1));
  await page.selectOption('select[data-action="track-voice"]', 'snare');
  await page.waitForTimeout(150);
  const vc2 = await page.evaluate(() => ({ voice: window.__CG__.store.activeTrack.voice, color: window.__CG__.store.activeTrack.color, dot: document.querySelector('#panel-right .track-item.active .dot')?.style.background ?? '' }));
  ok('换回 snare → 颜色 #ffe066（列表色点同步）', vc2.voice === 'snare' && vc2.color === '#ffe066' && /255,\s*224,\s*102|#ffe066/i.test(vc2.dot), JSON.stringify(vc2));

  const sidesInfo = () => page.evaluate(() => { const t = window.__CG__.store.activeTrack; return { n: t.points.length, closed: t.closed, steps: t.points.map((p) => p.step), val: document.querySelector('[data-role="sides-val"]')?.textContent ?? '' }; });
  await page.click('[data-action="sides-plus"]'); await page.waitForTimeout(150);
  let si = await sidesInfo();
  ok('＋边：五边形 → 六边形（6 顶点均匀、右侧显示 6 边）', si.n === 6 && si.closed && si.val === '6 边' && Math.abs(si.steps[1] - 16 / 6) < 0.01, JSON.stringify(si));
  await page.click('[data-action="sides-minus"]'); await page.waitForTimeout(150);
  await page.click('[data-action="sides-line"]'); await page.waitForTimeout(150);
  si = await sidesInfo();
  ok('变成线段：2 个对径顶点、不闭合、显示「线段」', si.n === 2 && !si.closed && si.val === '线段' && si.steps.join() === '0,8', JSON.stringify(si));
  await page.click('[data-action="sides-plus"]'); await page.waitForTimeout(150);
  si = await sidesInfo();
  ok('线段再 ＋边 → 3 边闭合三角形（0 / 5.333 / 10.667）', si.n === 3 && si.closed && si.val === '3 边' && Math.abs(si.steps[1] - 5.333) < 0.01, JSON.stringify(si));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(120);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(120);
  si = await sidesInfo();
  ok('撤销两步：回到五边形（5 边）', si.n === 5 && si.val === '5 边', JSON.stringify(si));

  const rotBefore = await page.evaluate(() => window.__CG__.store.activeTrack.points.map((p) => p.step));
  await page.click('[data-action="rotate-deg"][data-deg="15"]'); await page.waitForTimeout(150);
  const rotAfter = await page.evaluate(() => window.__CG__.store.activeTrack.points.map((p) => p.step));
  ok('整体旋转 +15°：五边形全部顶点同平移 0.667 步（相对间距不变）', rotAfter.every((s, i) => Math.abs((((s - rotBefore[i]) + 16) % 16) - (16 * 15) / 360) < 0.01), JSON.stringify({ before: rotBefore, after: rotAfter }));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(120);
  await page.evaluate(() => { const el = document.querySelector('input[data-action="track-rotate"]'); el.value = '10'; el.dispatchEvent(new Event('input', { bubbles: true })); el.value = '30'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(200);
  const rotAfter2 = await page.evaluate(() => window.__CG__.store.activeTrack.points.map((p) => p.step));
  ok('拖「整体旋转」滑条 30°：顶点整体平移 1.333 步（按增量累计）', rotAfter2.every((s, i) => Math.abs((((s - rotBefore[i]) + 16) % 16) - (16 * 30) / 360) < 0.01), JSON.stringify(rotAfter2));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(150);
  const rotBack = await page.evaluate(() => window.__CG__.store.activeTrack.points.map((p) => p.step));
  ok('一次拖动只进一次撤销栈：Ctrl+Z 回到旋转前', rotBack.join() === rotBefore.join(), JSON.stringify(rotBack));

  // 自定义形状：把当前五边形轨存进形状库
  const pentTrackId = await page.evaluate(() => window.__CG__.store.state.selectedTrackId);
  const libShapes0 = await page.evaluate(() => window.__CG__.getLibrary().shapes.length);
  await page.click('[data-action="save-shape"]'); await page.waitForTimeout(250);
  const libShapes1 = await page.evaluate(() => ({ n: window.__CG__.getLibrary().shapes.length, name: window.__CG__.getLibrary().shapes[0]?.name, u: window.__CG__.getLibrary().shapes[0]?.pts?.map((p) => p.u), cards: document.querySelectorAll('.shape-card.custom').length }));
  ok('「＋ 存为形状」：五边形轨的顶点存进自定义形状库（u=0,.2,.4,.6,.8；出现自定义卡片）', libShapes1.n === libShapes0 + 1 && libShapes1.cards === libShapes0 + 1 && libShapes1.u.length === 5 && Math.abs(libShapes1.u[1] - 0.2) < 1e-9, JSON.stringify(libShapes1));

  // 点击自定义形状卡 → 当前盘加一条同轮廓新轨；选中轨优先命中重叠顶点
  const trBeforeCustom = await page.evaluate(() => window.__CG__.store.activeDisc.tracks.length);
  await page.click('.shape-card.custom'); await page.waitForTimeout(250);
  const customAdded = await page.evaluate(() => { const c = window.__CG__; const d = c.store.activeDisc; const t = d.tracks[d.tracks.length - 1]; return { n: d.tracks.length, name: t.name, steps: t.points.map((p) => p.step), selected: c.store.state.selectedTrackId === t.id }; });
  ok('点击自定义形状卡：当前盘加一条同轮廓音轨（5 顶点，已选中）', customAdded.n === trBeforeCustom + 1 && customAdded.selected && customAdded.steps.length === 5 && Math.abs(customAdded.steps[1] - 3.2) < 1e-9, JSON.stringify(customAdded));
  const hitRes = await page.evaluate(() => { const c = window.__CG__; const d = c.store.activeDisc; const t = c.store.activeTrack; for (const i of [1, 2, 3]) { const p = c.scene.debugVertexScreen(d.id, t.id, i); const h = c.scene.hitVertex(p.x, p.y); if (h && h.trackId === t.id) return { ok: true, i, got: h.trackId }; } return { ok: false, want: t.id }; });
  ok('两条轨顶点投影完全重叠时：选中的那条轨优先被命中（先选轨再拖点）', hitRes.ok, JSON.stringify(hitRes));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(200); // 撤销「点击自定义形状」

  // 线段对径联动：选中五边形轨 → 变成线段 → 拖一个顶点 → 另一个自动到对面
  await page.evaluate((tid) => window.__CG__.store.selectTrack(tid), pentTrackId);
  await page.waitForTimeout(150);
  await page.click('[data-action="sides-line"]'); await page.waitForTimeout(200);
  const lineId = await page.evaluate(() => window.__CG__.store.state.selectedTrackId);
  const fromL = await page.evaluate((tid) => window.__CG__.scene.debugVertexScreen('d-trap', tid, 0), lineId);
  const toL = await page.evaluate(() => window.__CG__.scene.debugStepScreen('d-trap', 3, 0.9));
  await page.mouse.move(fromL.x, fromL.y); await page.mouse.down();
  for (let k = 1; k <= 8; k++) { await page.mouse.move(fromL.x + ((toL.x - fromL.x) * k) / 8, fromL.y + ((toL.y - fromL.y) * k) / 8); await page.waitForTimeout(15); }
  await page.mouse.up(); await page.waitForTimeout(250);
  const ptsL = await page.evaluate((tid) => window.__CG__.scene.debugPoints('d-trap', tid), lineId);
  ok('线段拖顶点到 3 步：两点变 3 与 11（对径联动，永不重叠）', ptsL.length === 2 && Math.abs(ptsL[0].step - 3) < 0.3 && Math.abs(ptsL[1].step - 11) < 0.35, JSON.stringify(ptsL));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(150);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(150);
  si = await sidesInfo();
  ok('撤销后回到五边形（5 边、闭合）', si.n === 5 && si.closed, JSON.stringify(si));

  // ── 7. 步数 / 时长 / 大小 ──
  await page.selectOption('select[data-action="disc-steps"]', '8');
  await page.waitForTimeout(200);
  await page.selectOption('select[data-action="disc-beats"]', '2');
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const el = document.querySelector('input[data-action="disc-radius"]');
    el.value = '130';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(250);
  const d2 = await page.evaluate(() => {
    const d = window.__CG__.store.state.discs.find((x) => x.id === 'd-trap');
    return { steps: d.steps, beats: d.beats, radius: d.radius, kick: d.tracks[0].points.map((p) => p.step) };
  });
  ok('改步数 16→8：原 TRAP kick 轨按相位比例重映射为 [0,3,4,6,7]', d2.steps === 8 && d2.kick.join() === '0,3,4,6,7', JSON.stringify(d2));
  ok('改时长 4→2 拍、盘大小 118%→130%', d2.beats === 2 && Math.abs(d2.radius - 1.3) < 1e-9, JSON.stringify({ beats: d2.beats, radius: d2.radius }));
  // 本盘音量：只改 TRAP；拖动时用这一盘的音色（snare）带该音量试听
  const volBefore = await page.evaluate(() => window.__CG__.store.state.discs.map((d) => d.volume));
  await page.evaluate(() => { window.__trigLog.length = 0; const el = document.querySelector('input[data-action="disc-volume"]'); el.value = '35'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(250);
  const volAfter = await page.evaluate(() => ({ vols: window.__CG__.store.state.discs.map((d) => d.volume), log: window.__trigLog.slice(), range: document.querySelector('input[data-action="disc-volume"]').value, label: [...document.querySelectorAll('#panel-left .range-row')].find((r) => r.innerText.includes('本盘音量'))?.innerText.replace(/\s+/g, ' ') ?? '' }));
  ok('本盘音量：只有 TRAP 变成 0.35，其它盘音量不变；面板显示 35%', Math.abs(volAfter.vols[2] - 0.35) < 1e-9 && volAfter.vols[0] === volBefore[0] && volAfter.vols[1] === volBefore[1] && volAfter.vols[3] === volBefore[3] && volAfter.range === '35' && /35%/.test(volAfter.label), JSON.stringify({ vols: volAfter.vols, label: volAfter.label }));
  ok('拖本盘音量时用这一盘当前音色（snare）按该音量试听（force 触发，level≈0.95×0.35）', volAfter.log.some((x) => x.f && x.v === 'snare' && x.l < 0.45 && x.l > 0.2), JSON.stringify(volAfter.log));

  const hint = await page.locator('#panel-left [data-hint="disc"]').innerText();
  ok('属性提示即时显示：第 3/4 段 · 本盘占 1.00 秒 · 每步 125 毫秒', /第 3\/4 段/.test(hint) && /1\.00 秒/.test(hint) && /125 毫秒/.test(hint), hint.replace(/\s+/g, ' '));
  const status2 = await page.locator('#statusbar').innerText();
  ok('时间轴总时长随单盘时长变化：一轮 6.00s', /6\.00s/.test(status2), status2.replace(/\s+/g, ' ').slice(-70));
  await shot('05-props-changed.png');

  // ── 8. 右键删点 / 双击加点（当前盘 TRAP，当前轨 = 五边形） ──
  const vt = await page.evaluate(() => { const c = window.__CG__; const t = c.store.activeTrack; return c.scene.debugVertexScreen(c.store.state.activeDiscId, t.id, t.points.length - 1); });
  const nBefore = await page.evaluate(() => window.__CG__.store.activeTrack.points.length);
  await page.mouse.click(vt.x, vt.y, { button: 'right' });
  await page.waitForTimeout(250);
  const nAfter = await page.evaluate(() => window.__CG__.store.activeTrack.points.length);
  ok('右键顶点删除', nAfter === nBefore - 1, `${nBefore} → ${nAfter}`);
  const emptySpot = await page.evaluate(() => window.__CG__.scene.debugStepScreen('d-trap', 5, 0.8));
  await page.mouse.dblclick(emptySpot.x, emptySpot.y);
  await page.waitForTimeout(250);
  const ptsAfterDbl = await page.evaluate(() => window.__CG__.store.activeTrack.points.map((p) => p.step));
  ok('双击盘面空白：在最近的步（5）加点', ptsAfterDbl.includes(5), JSON.stringify(ptsAfterDbl));

  // ── 8b. 圆盘库：整盘保存 → 新建工程 → 点库里的盘整盘加入 ──
  const libD0 = await page.evaluate(() => window.__CG__.getLibrary().discs.length);
  const curInfo = await page.evaluate(() => { const d = window.__CG__.store.activeDisc; return { name: d.name, tracks: d.tracks.length, steps: d.steps, beats: d.beats, radius: d.radius, color: d.color }; });
  await page.click('[data-action="save-disc-lib"]'); await page.waitForTimeout(250);
  const libD1 = await page.evaluate(() => ({ n: window.__CG__.getLibrary().discs.length, first: window.__CG__.getLibrary().discs[0], cards: document.querySelectorAll('.lib-disc').length }));
  ok('「＋ 存当前盘」：整盘存进圆盘库（含所有音轨与参数），出现库卡片', libD1.n === libD0 + 1 && libD1.cards === libD0 + 1 && libD1.first.tracks.length === curInfo.tracks && libD1.first.steps === curInfo.steps, JSON.stringify({ n: libD1.n, tracks: libD1.first.tracks.length, curTracks: curInfo.tracks }));
  await page.click('[data-action="new-project"]'); await page.waitForTimeout(350);
  const beforeLibAdd = await page.evaluate(() => window.__CG__.store.state.discs.length);
  await page.click('.lib-disc'); await page.waitForTimeout(400);
  const added = await page.evaluate(() => { const s = window.__CG__.store.state; const i = s.discs.findIndex((d) => d.id === s.activeDiscId); const d = s.discs[i]; return { n: s.discs.length, idx: i, name: d.name, tracks: d.tracks.length, steps: d.steps, beats: d.beats, radius: d.radius, color: d.color, sel: d.tracks.some((t) => t.id === s.selectedTrackId) }; });
  ok('新建工程后点一下圆盘库条目：整盘加入时间轴（紧跟当前盘；音轨数/步数/拍数/大小/颜色一致）', added.n === beforeLibAdd + 1 && added.idx === 1 && added.tracks === curInfo.tracks && added.steps === curInfo.steps && added.beats === curInfo.beats && Math.abs(added.radius - curInfo.radius) < 1e-9 && added.color === curInfo.color && added.sel, JSON.stringify(added));
  await shot('11-disc-library.png');
  await page.click('[data-action="new-project"]'); await page.waitForTimeout(300);

  // ── 9. 时间顺序播放：盘 = 一段时间，播完一段轮到下一段 ──
  await page.click('[data-action="new-project"]');
  await page.waitForTimeout(350);
  await pauseAndRewind();
  await setBpm(240); // HOUSE 1s → REGGAETON 1s → TRAP 1s → AMEN 0.5s → 循环
  await page.waitForTimeout(200);
  const follow0 = await page.evaluate(() => ({ follow: window.__CG__.store.state.followPlayhead, checked: document.getElementById('chk-follow').checked }));
  ok('「跟随播放头」默认开启（顶栏勾选与状态一致）', follow0.follow && follow0.checked, JSON.stringify(follow0));
  await page.evaluate(() => { window.__trigLog = []; });
  await page.click('#btn-play');
  const order = ['d-reggaeton', 'd-trap', 'd-amen'];
  let lastOk = false;
  for (const id of order) {
    const reached = await page.waitForFunction((want) => window.__CG__.store.state.activeDiscId === want, id, { timeout: 3200 }).then(() => true).catch(() => false);
    const st = await page.evaluate(() => ({ active: window.__CG__.store.state.activeDiscId, t: window.__CG__.engine.time }));
    if (id === 'd-reggaeton') {
      ok('时间顺序：HOUSE 播完 → 自动轮到 REGGAETON（当前盘/相机跟随切过去）', reached, JSON.stringify(st));
      // 切盘会重建视觉（首帧时 sweep 默认隐藏）→ 等几帧直到指针按播放头更新
      const swOk = await page.waitForFunction(() => { const c = window.__CG__.scene; const r = c.debugSweep('d-reggaeton'); return !!r && r.visible === true && Math.abs(r.rotationY) > 0.01 && c.debugSweep('d-house').visible === false; }, null, { timeout: 2000 }).then(() => true).catch(() => false);
      const tr = await page.evaluate(() => ({ tl: window.__trigLog.map((x) => x.v + '@' + x.t), sweeps: ['d-house', 'd-reggaeton', 'd-trap'].map((x) => ({ id: x, ...window.__CG__.scene.debugSweep(x) })) }));
      const tOf = (s) => parseFloat(s.split('@')[1]);
      ok('播放起点 t≈0 的第 0 步 kick 触发（第一个音没被吞）', tr.tl.some((s) => s.startsWith('kick@') && tOf(s) < 0.25), JSON.stringify(tr.tl.slice(0, 6)));
      ok('切到 REGGAETON 的那一下（t≈1.0）：段首第 0 步 kick 也触发（段首第一个音没被吞）', tr.tl.some((s) => s.startsWith('kick@') && tOf(s) >= 0.99 && tOf(s) < 1.2), JSON.stringify(tr.tl));
      const swReg = tr.sweeps.find((x) => x.id === 'd-reggaeton');
      const swHouse = tr.sweeps.find((x) => x.id === 'd-house');
      ok('扫描指针只出现在正在播放的盘上，并随相位旋转（其余盘隐藏）', swOk && swReg.visible === true && Math.abs(swReg.rotationY) > 0.01 && swHouse.visible === false, JSON.stringify(tr.sweeps));
      const viewPlay = await page.evaluate(() => ({ view: window.__CG__.scene.debugView(), vis: ['d-house', 'd-reggaeton', 'd-trap', 'd-amen'].map((x) => window.__CG__.scene.debugDisc(x)?.visible) }));
      ok('点播放 → 圆柱视图：所有圆盘都露出（当前盘高亮 + 相机跟随）', viewPlay.view.mode === 'play' && viewPlay.vis.every(Boolean), JSON.stringify(viewPlay));

      await shot('06-sequence-reggaeton.png');
    }
    lastOk = reached;
    if (!reached) { ok(`时间顺序：按序轮到 ${id}`, false, JSON.stringify(st)); break; }
  }
  ok('时间顺序：TRAP → AMEN BREAK', lastOk);
  // 放完一遍直接停下（不循环）
  const stopped = await page.waitForFunction(() => { const c = window.__CG__; return !c.engine.playing && Math.abs(c.engine.time - 3.5) < 0.03; }, null, { timeout: 3000 }).then(() => true).catch(() => false);
  await page.waitForTimeout(300); // 状态栏每 120ms 刷新一次
  const endSt = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, t: window.__CG__.engine.time, active: window.__CG__.store.state.activeDiscId, status: document.getElementById('statusbar').innerText.replace(/\s+/g, ' '), logLen: window.__trigLog.length }));
  ok('放完一遍直接停下（不循环）：停在总长 3.5s、最后一段 AMEN BREAK、状态栏显示「播完」与第 4/4 段', stopped && Math.abs(endSt.t - 3.5) < 0.03 && endSt.active === 'd-amen' && /播完/.test(endSt.status) && /播放段 4\/4/.test(endSt.status), JSON.stringify({ stopped, playing: endSt.playing, t: endSt.t, active: endSt.active, status: endSt.status.replace(/\s+/g, ' ').slice(0, 170) }));
  await page.waitForTimeout(900);
  const endSt2 = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, t: window.__CG__.engine.time, status: document.getElementById('statusbar').innerText, view: window.__CG__.scene.debugView(), vis: ['d-house', 'd-reggaeton', 'd-trap', 'd-amen'].filter((x) => window.__CG__.scene.debugDisc(x)?.visible), logLen: window.__trigLog.length }));
  ok('停下后不再前进、不再触发音（0.9s 后时间仍是 3.5s、触发日志没有新增）', !endSt2.playing && Math.abs(endSt2.t - 3.5) < 0.03 && endSt2.logLen === endSt.logLen && /播完/.test(endSt2.status), JSON.stringify({ t: endSt2.t, logDelta: endSt2.logLen - endSt.logLen }));
  ok('停下后回到编辑视图：只显示最后一段这一盘、镜头拉近（不是停在半播的圆柱上）', endSt2.view.mode === 'edit' && endSt2.view.dist < 9 && endSt2.vis.length === 1 && endSt2.vis[0] === 'd-amen', JSON.stringify({ view: endSt2.view, vis: endSt2.vis }));
  // 再点播放：从头开始（第 1 段 HOUSE）
  await page.click('#btn-play');
  await page.waitForTimeout(260);
  const replay = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, t: window.__CG__.engine.time, active: window.__CG__.store.state.activeDiscId, view: window.__CG__.scene.debugView() }));
  ok('播完后再点播放：从头开始（t < 1.0、回到第 1 段 HOUSE、圆柱视图）', replay.playing && replay.t >= 0 && replay.t < 1.0 && replay.active === 'd-house' && replay.view.mode === 'play', JSON.stringify(replay));
  await page.click('#btn-play'); // 暂停
  await page.waitForTimeout(200);

  // 关闭「跟随播放头」：播放段照常换，但编辑盘不被拉走（重新从 0 播放）
  await page.uncheck('#chk-follow');
  await pauseAndRewind();
  await page.click('.disc-item[data-id="d-house"]'); // 编辑盘停在 HOUSE
  await page.waitForTimeout(80);
  await page.click('#btn-play');
  const kept = await page.waitForFunction(() => { const c = window.__CG__; return c.engine.time > 1.15 && c.store.state.activeDiscId === 'd-house'; }, null, { timeout: 3000 }).then(() => true).catch(() => false);
  ok('关闭「跟随播放头」后：播放已进入下一段（t>1.15s），但当前编辑盘仍是 HOUSE（不被拉走）', kept, JSON.stringify(await page.evaluate(() => ({ active: window.__CG__.store.state.activeDiscId, t: window.__CG__.engine.time }))));
  await shot('06-no-follow.png');
  await page.click('#btn-play');
  await page.waitForTimeout(150);
  await page.evaluate(() => { const el = document.getElementById('chk-follow'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });

  // ── 9b. 播放中沿功能环往里拨顶点：只改力度，不补触发已扫过的音（120 BPM、HOUSE 段 2s 内做，等视图过渡完成）──
  await page.click('[data-action="new-project"]');
  await page.waitForTimeout(300);
  await pauseAndRewind();
  await setBpm(120);
  await page.evaluate(() => { window.__trigLog = []; });
  await page.click('#btn-play');
  await page.waitForTimeout(800); // 视图过渡 520ms 完成；t≈0.8s 仍在 HOUSE（0–2s）
  const bd = await page.evaluate(() => { const c = window.__CG__; const v = c.scene.discVisuals.get('d-house'); const d = c.store.state.discs[0]; return { wasHead: v.wasHead, logLen: window.__trigLog.length, trackId: d.tracks[0].id, active: c.store.state.activeDiscId, t: c.engine.time, view: c.scene.debugView() }; });
  ok('播放中拖点前置：当前盘 HOUSE 正在播放（圆柱视图、时序在走）', bd.active === 'd-house' && bd.wasHead === true && bd.view.mode === 'play', JSON.stringify(bd));
  if (bd.active === 'd-house' && bd.wasHead) {
    const fv = await page.evaluate((tid) => window.__CG__.scene.debugVertexScreen('d-house', tid, 1), bd.trackId);
    const tv = await page.evaluate(() => window.__CG__.scene.debugStepScreen('d-house', 4, 0.55));
    if (fv && tv) {
      await page.mouse.move(fv.x, fv.y); await page.mouse.down();
      for (let k = 1; k <= 6; k++) { await page.mouse.move(fv.x + ((tv.x - fv.x) * k) / 6, fv.y + ((tv.y - fv.y) * k) / 6); await page.waitForTimeout(10); }
      await page.mouse.up();
      await page.waitForTimeout(100);
    }
    const ad = await page.evaluate(({ tid, logLen }) => { const c = window.__CG__; const v = c.scene.discVisuals.get('d-house'); return { wasHead: v.wasHead, newLogs: window.__trigLog.slice(logLen).filter((x) => !x.f).map((x) => x.v + '@' + x.t), level: c.scene.debugPoints('d-house', tid)[1].level, t: c.engine.time }; }, { tid: bd.trackId, logLen: bd.logLen });
    ok('播放中沿功能环往里拨顶点：level 0.97 → ≈0.55（只改力度）', ad.level < 0.75 && ad.level > 0.4, `level=${ad.level} t=${ad.t}`);
    ok('播放中拨动顶点不会补触发已扫过的音（视觉重建继承播放时序；正常触发 ≤ 5 条）', ad.wasHead === true && ad.newLogs.length <= 5, JSON.stringify(ad.newLogs));
  }
  await shot('12-drag-while-playing.png');
  await page.click('#btn-play');
  await page.waitForTimeout(200);
  await pauseAndRewind();
  await setBpm(240);

  // ── 10. 导出 / 导入工程 ──
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="export-project"]')]);
  const dl = path.join(shots, 'exported-project.json');
  await download.saveAs(dl);
  const exported = JSON.parse(fs.readFileSync(dl, 'utf8'));
  ok('导出工程 JSON：4 盘、BPM 240、带 followPlayhead', exported.discs.length === 4 && exported.bpm === 240 && exported.followPlayhead === true, `name=${download.suggestedFilename()} bpm=${exported.bpm}`);
  await page.click('[data-action="new-project"]');
  await page.waitForTimeout(300);
  await page.setInputFiles('#file-project', dl);
  await page.waitForTimeout(450);
  const imp = await page.evaluate(() => ({ bpm: window.__CG__.store.state.bpm, n: window.__CG__.store.state.discs.length }));
  ok('导入工程：还原为 BPM 240 / 4 盘', imp.bpm === 240 && imp.n === 4, JSON.stringify(imp));

  // ── 11. 自动保存 + 刷新恢复 ──
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('canvas[data-testid="stage"]', { timeout: 15000 });
  await page.waitForTimeout(1400);
  s = await S();
  ok('刷新后从 localStorage 恢复工程（BPM 240 / 4 盘）', s.bpm === 240 && s.discs === 4, JSON.stringify({ bpm: s.bpm, n: s.discs, active: s.active }));
  await pauseAndRewind();

  // ── 12. 视角：左键拖空白 = 旋转 ──
  const cam0 = await page.evaluate(() => { const c = window.__CG__; return { x: c.scene.camera.position.x, y: c.scene.camera.position.y, z: c.scene.camera.position.z }; });
  await page.mouse.move(740, 150);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(740 + 14 * k, 150 + 5 * k);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const cam1 = await page.evaluate(() => { const c = window.__CG__; return { x: c.scene.camera.position.x, y: c.scene.camera.position.y, z: c.scene.camera.position.z }; });
  ok('左键拖空白：旋转 3D 视角（相机位置变化）', Math.hypot(cam1.x - cam0.x, cam1.y - cam0.y, cam1.z - cam0.z) > 0.2, JSON.stringify(cam1));
  await shot('07-orbit.png');
  // 等 OrbitControls 的旋转惯性（damping）衰减完再测平移；headless 低帧率下衰减慢，先一次性消化掉残余惯性
  await page.evaluate(() => { const c = window.__CG__.scene.controls; c.enableDamping = false; c.update(); c.enableDamping = true; });
  await page.waitForTimeout(200);

  // ── 13. 视角：右键拖空白 = 上下平移（不改变选中盘） ──
  const y0 = await page.evaluate(() => { const c = window.__CG__; return { cam: c.scene.camera.position.y, tgt: c.scene.controls.target.y, active: c.store.state.activeDiscId }; });
  await page.mouse.move(740, 170);
  await page.mouse.down({ button: 'right' });
  for (let k = 1; k <= 8; k++) { await page.mouse.move(740, 170 + 10 * k); await page.waitForTimeout(12); }
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(200);
  const y1 = await page.evaluate(() => { const c = window.__CG__; return { cam: c.scene.camera.position.y, tgt: c.scene.controls.target.y, active: c.store.state.activeDiscId }; });
  ok('右键拖空白：相机与看向点一起上移（上下平移视角），选中盘不变', y1.tgt - y0.tgt > 0.3 && Math.abs((y1.cam - y0.cam) - (y1.tgt - y0.tgt)) < 0.02 && y1.active === y0.active, JSON.stringify({ camDy: +(y1.cam - y0.cam).toFixed(3), tgtDy: +(y1.tgt - y0.tgt).toFixed(3), active: y1.active }));
  await page.waitForTimeout(700);
  const y2 = await page.evaluate(() => { const c = window.__CG__; return { cam: c.scene.camera.position.y, tgt: c.scene.controls.target.y }; });
  ok('平移后视角停在新高度（不会被自动拉回）', Math.abs(y2.cam - y1.cam) < 1e-6 && Math.abs(y2.tgt - y1.tgt) < 1e-6, JSON.stringify(y2));
  await shot('08-panned.png');

  // ── 14. 添加盘 / 撤销 ──
  const n0 = (await S()).discs;
  await page.click('[data-action="add-disc"]');
  await page.waitForTimeout(350);
  s = await S();
  ok('添加圆盘（新的一段）：4 → 5 段', s.discs === n0 + 1, `discs=${s.discs} active=${s.active}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  s = await S();
  ok('撤销添加圆盘：回到 4 段', s.discs === n0, `discs=${s.discs}`);

  // ── 15. 形状库拖拽：把三角形拖进 HOUSE 圆盘 ──
  await page.evaluate(() => window.__CG__.store.setActiveDisc('d-house'));
  await page.waitForTimeout(950);
  const houseTracks0 = await page.evaluate(() => window.__CG__.store.state.discs[0].tracks.length);
  const dropAt = await page.evaluate(() => window.__CG__.scene.debugStepScreen('d-house', 4, 0.85));
  const cardBox = await page.locator('.shape-card[data-id="triangle"]').boundingBox();
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) {
    await page.mouse.move(cardBox.x + cardBox.width / 2 + ((dropAt.x - (cardBox.x + cardBox.width / 2)) * k) / 10, cardBox.y + cardBox.height / 2 + ((dropAt.y - (cardBox.y + cardBox.height / 2)) * k) / 10);
    await page.waitForTimeout(15);
  }
  await shot('09-dragging-shape.png');
  await page.mouse.up();
  await page.waitForTimeout(350);
  const dropped = await page.evaluate(() => {
    const c = window.__CG__; const d = c.store.state.discs[0]; const t = d.tracks[d.tracks.length - 1];
    return { n: d.tracks.length, name: t.name, steps: t.points.map((p) => p.step), levels: t.points.map((p) => p.level), selected: c.store.state.selectedTrackId === t.id, active: c.store.state.activeDiscId, activeTrackName: document.querySelector('#panel-right .track-item.active .disc-name')?.textContent ?? '' };
  });
  ok('拖三角形进 HOUSE 圆盘：该盘多一条 3 顶点音轨', dropped.n === houseTracks0 + 1 && dropped.name === '三角形' && dropped.steps.length === 3, JSON.stringify(dropped.steps));
  ok('落点方向 = 形状起点（step≈4，均匀间隔 5.333）', Math.abs(dropped.steps[0] - 4) < 0.4 && Math.abs((dropped.steps[1] - dropped.steps[0]) - 5.333) < 0.15, JSON.stringify(dropped.steps));
  ok('放下后：落点所在盘为当前盘、新形状为当前轨（左右面板同步）', dropped.selected && dropped.active === 'd-house' && dropped.activeTrackName === '三角形', JSON.stringify({ active: dropped.active, activeTrackName: dropped.activeTrackName }));
  await shot('10-shape-dropped.png');

  // ── 16. 加载本地音频（可选：参考视频音轨） ──
  const sample = process.env.CG_SAMPLE || 'D:/大胖鱼/output/circle-music-plugin/ref/ref_audio.wav'; // 本地可选夹具：整段音频加载测试（不存在则 SKIP）
  if (fs.existsSync(sample)) {
    await pauseAndRewind();
    await page.setInputFiles('#file-audio', sample);
    await page.waitForTimeout(1600);
    const a = await page.evaluate(() => { const e = window.__CG__.engine; return { has: e.hasAudio, dur: e.audioDuration, name: e.audioName }; });
    ok('加载音频：解码成功（68.7s 参考音轨）', a.has && a.dur > 60 && a.dur < 70, JSON.stringify(a));
    const label = await page.locator('#audio-name').innerText();
    ok('顶栏显示已加载音频名与时长', /ref_audio\.wav/.test(label) && /\d+\.\d+s/.test(label), label);
    await page.click('#btn-play');
    await page.waitForTimeout(650);
    const ap = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, ctx: window.__CG__.engine.ctxState, hasSource: !!window.__CG__.engine.source, view: window.__CG__.scene.debugView() }));
    ok('加载音频后播放：时钟在跑且音频源已启动', ap.playing && ap.ctx === 'running' && ap.hasSource, JSON.stringify(ap));
    ok('播放中为圆柱视图', ap.view.mode === 'play', JSON.stringify(ap.view));
    await page.click('#btn-play');
    await page.waitForTimeout(900);
    const pv = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, view: window.__CG__.scene.debugView(), vis: ['d-house', 'd-reggaeton', 'd-trap', 'd-amen'].filter((x) => window.__CG__.scene.debugDisc(x)?.visible) }));
    ok('暂停 → 回到编辑视图（只显示当前盘、镜头拉近）', !pv.playing && pv.view.mode === 'edit' && pv.view.dist < 9 && pv.vis.length === 1, JSON.stringify(pv));

    // ── 17. v0.9：识别停用 → 用户自己上传音频（我的音色）→ 建音轨 / 按它的节拍铺点 ──
    const noAnalyze = await page.evaluate(() => ({ btn: !!document.querySelector('#btn-analyze'), uploadBtn: !!document.querySelector('#btn-upload-tone'), hasAnalyze: typeof window.__CG__.analyzeAudio !== 'undefined', hasLast: typeof window.__CG__.getLastAnalysis !== 'undefined', toneCard: !!document.querySelector('.tone-card') }));
    ok('识别入口已下线：没有「识别音轨」按钮 / 摘要，顶栏换成「♫ 上传音色」+ 左面板「我的音色」', !noAnalyze.btn && noAnalyze.uploadBtn && !noAnalyze.hasAnalyze && !noAnalyze.hasLast && noAnalyze.toneCard, JSON.stringify(noAnalyze));
    // 造一个 1.6s 的小 WAV（3 次等间隔点击 @0.15/0.55/0.95s）当「用户上传的节拍音频」
    const wavPath = path.join(shots, 'cg-e2e-tone01.wav');
    {
      const sr = 22050, dur = 1.6, n = Math.round(sr * dur);
      const data = new Float32Array(n);
      for (const t of [0.15, 0.55, 0.95]) { const i0 = Math.round(t * sr); for (let i = 0; i < Math.round(0.04 * sr); i++) data[i0 + i] += Math.sin((2 * Math.PI * 300 * i) / sr) * 0.8 * Math.exp(-i / (0.008 * sr)); }
      const buf = Buffer.alloc(44 + n * 2);
      buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), 44 + i * 2);
      fs.writeFileSync(wavPath, buf);
    }
    // 回到默认工程（前面测试改了很多），确认起点干净
    await page.evaluate(() => { window.__CG__.engine.pause(); });
    await page.click('[data-action="new-project"]');
    await page.waitForTimeout(300);
    const T0 = await page.evaluate(() => { const c = window.__CG__; const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); return { bpm: s.bpm, disc: d.id, steps: d.steps, beats: d.beats, tracks: d.tracks.length, allTracks: s.discs.reduce((a, x) => a + x.tracks.length, 0), tones: c.getWorkspace().tones.length }; });
    ok('开始前：新建默认工程（120 BPM），音色库为空', T0.bpm === 120 && T0.tracks >= 1 && T0.tones === 0, JSON.stringify(T0));
    await page.setInputFiles('#file-tone', wavPath);
    await page.waitForFunction(() => document.querySelectorAll('.tone-item').length >= 1, null, { timeout: 15000 });
    const T1 = await page.evaluate(() => { const c = window.__CG__; const ws = c.getWorkspace(); const t = ws.tones[0]; return { n: ws.tones.length, id: t.id, name: t.name, sr: t.sr, dur: t.duration, orig: t.originalDuration, pcmLen: t.pcm.length, itemText: document.querySelector('.tone-item').innerText.replace(/\s+/g, ' '), saved: !!localStorage.getItem('circlegroove.workspace.v1') }; });
    ok('上传音频 → 出现在「我的音色」：解码为 22050Hz 单声道 PCM（原长 1.6s / 存前 1.0s，峰值归一），名字取自文件名', T1.n === 1 && T1.name === 'cg-e2e-tone01' && T1.sr === 22050 && Math.abs(T1.dur - 1.0) < 0.02 && Math.abs(T1.orig - 1.6) < 0.05 && T1.pcmLen > 5000 && /cg-e2e-tone01/.test(T1.itemText) && T1.saved, JSON.stringify({ ...T1, pcmLen: T1.pcmLen }));
    await shot('16-tone-uploaded.png');
    await page.click('.tone-item [data-action="preview-tone"]');
    await page.waitForTimeout(250);
    ok('点「▶」试听我的音色不报错', errors.length === 0, errors.slice(0, 1).join(''));
    // ＋建轨（自己布点）→ 当前盘多一条空轨（sampleId = tone id，voice 'none'，名字 = 音色名）
    await page.click('.tone-item [data-action="add-tone-track"]');
    await page.waitForTimeout(300);
    const T2 = await page.evaluate(() => { const c = window.__CG__; const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); const t = d.tracks.find((x) => x.id === s.selectedTrackId); return { tracks: d.tracks.length, name: t && t.name, sampleId: t && t.sampleId, voice: t && t.voice, color: t && t.color, points: t && t.points.length, samplesInState: Object.keys(s.samples || {}), hasSample: t ? c.engine.hasSample(t.sampleId) : false, trackItemText: [...document.querySelectorAll('.track-item')].map((x) => x.innerText.replace(/\s+/g, ' ')).pop() }; });
    ok('「＋ 建轨 · 自己布点」→ 当前盘多 1 条空轨：sampleId = 我的音色、voice=none、名字=音色名；音色 PCM 写进工程并已注册进引擎', T2.tracks === T0.tracks + 1 && T2.name === 'cg-e2e-tone01' && T2.sampleId === T1.id && T2.voice === 'none' && T2.points === 0 && T2.samplesInState.includes(T1.id) && T2.hasSample && /我的音色/.test(T2.trackItemText || ''), JSON.stringify(T2));
    ok('右面板：选中的是我的音色轨 → 显示「我的上传（采样）+ ▶ 试听」而不是合成音色下拉', await page.evaluate(() => document.querySelectorAll('#panel-right select[data-action="track-voice"]').length === 0 && !!document.querySelector('[data-action="preview-sample"]')));
    // 双击盘面空白 → 在选中轨加点（用户自己布节拍）
    await page.mouse.dblclick(660, 560);
    await page.waitForTimeout(350);
    const T3 = await page.evaluate(() => { const c = window.__CG__; const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); const t = d.tracks.find((x) => x.id === s.selectedTrackId); return { points: t.points.map((p) => ({ step: p.step, level: p.level })), steps: d.steps, n: t.points.length }; });
    ok('双击盘面空白处：给这条我的音色轨加了 1 个顶点（step 落在 0..steps-1）', T3.n === 1 && T3.points[0].step >= 0 && T3.points[0].step < T3.steps && T3.points[0].level > 0, JSON.stringify(T3));
    await page.click('[data-action="preview-sample"]');
    await page.waitForTimeout(220);
    ok('点采样轨的「▶ 试听」不报错（放的是上传的音频）', errors.length === 0, errors.slice(0, 1).join(''));
    // ♪ 按它的节拍铺点 → 新增一条有空顶点的轨（3 个音头，按盘时长平铺）
    await page.click('.tone-item [data-action="add-tone-beat"]');
    await page.waitForTimeout(320);
    const T4 = await page.evaluate(() => { const c = window.__CG__; const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); const t = d.tracks.find((x) => x.id === s.selectedTrackId); const tr = [...d.tracks].filter((x) => x.sampleId === c.getWorkspace().tones[0].id); return { tracks: d.tracks.length, name: t && t.name, sampleId: t && t.sampleId, steps: t.points.map((p) => p.step), discDur: d.beats * 60 / s.bpm, discSteps: d.steps, sameToneTracks: tr.length }; });
    ok('「♪ 按它的节拍铺点」→ 用上传音频的 3 个音头循环铺满当前盘，成为一条有顶点的音轨（与手拨那条同音色但各自独立）', T4.tracks === T0.tracks + 2 && T4.name === 'cg-e2e-tone01' && T4.sampleId === T1.id && T4.steps.length >= 1 && T4.steps.every((sp) => sp >= 0 && sp < T4.discSteps) && T4.sameToneTracks === 2, JSON.stringify(T4));
    await shot('17-tone-tracks.png');
    await page.click('#btn-play');
    await page.waitForTimeout(900);
    const T5 = await page.evaluate(() => ({ playing: window.__CG__.engine.playing, ctx: window.__CG__.engine.ctxState }));
    ok('带我的音色轨播放：时钟在跑、无报错', T5.playing && T5.ctx === 'running' && errors.length === 0, JSON.stringify(T5));
    await page.click('#btn-play');
    await page.waitForTimeout(350);
    // 文件栏：「＋ 存到我的工程」→ 我的工程 1 条；刷新后：音色库仍在 + 当前工程的采样轨/采样恢复
    await page.click('[data-fb-save="1"]');
    await page.waitForTimeout(300);
    const T6 = await page.evaluate(() => { const ws = window.__CG__.getWorkspace(); return { manual: ws.files.filter((f) => f.folder === 'manual').map((f) => ({ name: f.name, tracks: f.tracks, bpm: f.bpm })), activeFile: ws.files.find((f) => f.id === ws.activeFileId)?.name || null, analyzed: ws.files.filter((f) => f.folder === 'analyzed').length }; });
    ok('「＋ 存到我的工程」：把带我的音色轨的工程存进文件栏「我的工程」并成为当前文件', T6.manual.length === 1 && T6.manual[0].tracks === T0.allTracks + 2 && T6.manual[0].bpm === T0.bpm && /^工程 /.test(T6.activeFile || ''), JSON.stringify(T6));
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(1600);
    const T7 = await page.evaluate(() => { const c = window.__CG__; const ws = c.getWorkspace(); const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); const t = ws.tones[0]; const toneTracks = d.tracks.filter((x) => !!x.sampleId); return { tones: ws.tones.length, toneName: t && t.name, tonePcm: t ? t.pcm.length : 0, itemCount: document.querySelectorAll('.tone-item').length, manual: ws.files.filter((f) => f.folder === 'manual').length, activeFile: ws.files.find((f) => f.id === ws.activeFileId)?.name || null, stateTracks: d.tracks.length, toneTracks: toneTracks.length, sampleIds: toneTracks.map((x) => x.sampleId), samplesInState: Object.keys(s.samples || {}), engineHas: Object.keys(s.samples || {}).every((id) => c.engine.hasSample(id)), uploadBtn: !!document.querySelector('#btn-upload-tone'), noAnalyze: !document.querySelector('#btn-analyze') }; });
    ok('刷新页面后：我的音色库仍在（PCM 持久化）、「我的工程」文件仍在并自动恢复、当前工程里的我的音色轨与采样也都在（引擎已注册）', T7.tones === 1 && T7.toneName === 'cg-e2e-tone01' && T7.tonePcm > 5000 && T7.itemCount === 1 && T7.manual === 1 && /^工程 /.test(T7.activeFile || '') && T7.toneTracks === 2 && T7.sampleIds.every((id) => id === T1.id) && T7.samplesInState.includes(T1.id) && T7.engineHas && T7.uploadBtn && T7.noAnalyze, JSON.stringify({ tones: T7.tones, itemCount: T7.itemCount, manual: T7.manual, activeFile: T7.activeFile, toneTracks: T7.toneTracks, samplesInState: T7.samplesInState, engineHas: T7.engineHas }));
    await page.click('.tone-item [data-action="preview-tone"]');
    await page.waitForTimeout(220);
    // 删除音色库里的音色：库变空，但已建的轨道仍在
    await page.click('.tone-item [data-action="remove-tone"]');
    await page.waitForTimeout(250);
    const T8 = await page.evaluate(() => { const c = window.__CG__; const s = c.store.state; const d = s.discs.find((x) => x.id === s.activeDiscId); return { tones: c.getWorkspace().tones.length, itemCount: document.querySelectorAll('.tone-item').length, toneTracksInCurrentDisc: d.tracks.filter((x) => !!x.sampleId).length }; });
    ok('从「我的音色」删除音色：库清空，但当前工程里已建的轨道和采样不受影响', T8.tones === 0 && T8.itemCount === 0 && T8.toneTracksInCurrentDisc >= 1, JSON.stringify(T8));
    await shot('18-tone-after-reload.png');
  } else {
    console.log('SKIP  参考音轨不存在，跳过音频加载测试');
  }

  await page.waitForTimeout(300);
  ok('全程无控制台错误 / 未捕获异常', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  ok('测试脚本未抛异常', false, String(err && err.stack || err));
  try { await shot('99-failure.png'); } catch { /* ignore */ }
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n===== ${passed}/${results.length} passed =====`);
fs.writeFileSync(path.join(shots, 'e2e-results.json'), JSON.stringify({ when: new Date().toISOString(), url: URL, passed, total: results.length, results, errors }, null, 1));
process.exit(passed === results.length ? 0 : 1);
