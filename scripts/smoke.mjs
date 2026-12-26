// 冒烟测试：加载页面 → 收集控制台错误 → 截图
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'C:/Users/ZhuanZ1/.dsh/profiles/desktop/node_modules/playwright-core');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });

const URL = process.env.CG_URL || 'http://127.0.0.1:4178/';
const exe = process.env.CG_CHROME || 'C:/Users/ZhuanZ1/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';

const browser = await chromium.launch({
  executablePath: exe, headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('canvas[data-testid="stage"]', { timeout: 15000 });
await page.waitForTimeout(1600);

const info = await page.evaluate(() => {
  const cg = window.__CG__;
  if (!cg) return { ok: false };
  const r = cg.scene.renderer.info.render;
  return {
    ok: true,
    discs: cg.store.state.discs.length,
    active: cg.store.state.activeDiscId,
    calls: r.calls,
    triangles: r.triangles,
    gl: cg.scene.renderer.getContext().getParameter(cg.scene.renderer.getContext().VERSION),
  };
});
console.log('info:', JSON.stringify(info));
await page.screenshot({ path: path.join(shots, 'smoke-01.png') });
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
