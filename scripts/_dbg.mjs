// 临时诊断：播放时采样 sweep 状态与视觉重建次数
import { chromium } from 'file:///C:/Users/ZhuanZ1/.dsh/profiles/desktop/node_modules/playwright-core/index.mjs';
const browser = await chromium.launch({ executablePath: 'C:/Users/ZhuanZ1/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('console.error:', m.text()); });
page.on('pageerror', (e) => console.log('pageerror:', e.message));
await page.goto('http://127.0.0.1:4178/');
await page.waitForTimeout(1200);
await page.evaluate(() => {
  localStorage.clear();
  const c = window.__CG__;
  window.__buildN = 0;
  const orig = c.scene.buildDiscVisual.bind(c.scene);
  c.scene.buildDiscVisual = (...a) => { window.__buildN++; return orig(...a); };
  let sn = 0; const os = c.scene.syncState.bind(c.scene); c.scene.syncState = (...a) => { sn++; window.__syncN = sn; return os(...a); };
  c.store.replace((window.__mk = null) ? null : c.store.state);
});
await page.reload();
await page.waitForTimeout(1000);
await page.evaluate(() => {
  const c = window.__CG__;
  window.__buildN = 0; window.__syncN = 0;
  const orig = c.scene.buildDiscVisual.bind(c.scene);
  c.scene.buildDiscVisual = (...a) => { window.__buildN++; return orig(...a); };
  const os = c.scene.syncState.bind(c.scene); c.scene.syncState = (...a) => { window.__syncN++; return os(...a); };
});
await page.click('#btn-play');
for (let i = 0; i < 14; i++) {
  await page.waitForTimeout(250);
  const s = await page.evaluate(() => { const c = window.__CG__; return { t: +c.engine.time.toFixed(2), active: c.store.state.activeDiscId, build: window.__buildN, sync: window.__syncN, sw: ['d-house', 'd-reggaeton', 'd-trap', 'd-amen'].map((x) => { const d = c.scene.debugSweep(x); return d ? `${x.slice(2)}:${d.visible ? 'V' : '-'}${d.rotationY.toFixed(1)}` : x; }) }; });
  console.log(JSON.stringify(s));
}
await browser.close();
