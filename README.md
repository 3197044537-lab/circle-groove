# CircleGroove · 圆环律动

**把你的声音做成会转的节拍。** 一个纯前端的 3D 圆盘鼓点编辑器：每个圆盘是一段时间、每条音轨是一圈发光的圆环，拨动顶点就是节拍；音色可以用内置合成鼓，**也可以用你自己上传的鼓声 / 音效 / 节拍音频**。

[![在线体验（GitHub Pages）](https://img.shields.io/badge/在线体验-3197044537--lab.github.io%2Fcircle--groove-5fd0ff?style=flat-square)](https://3197044537-lab.github.io/circle-groove/)
[![备用线路（Surge）](https://img.shields.io/badge/备用线路-circle--groove.surge.sh-ffb26b?style=flat-square)](https://circle-groove.surge.sh)
[![GitHub](https://img.shields.io/badge/GitHub-3197044537--lab%2Fcircle--groove-24292f?style=flat-square&logo=github)](https://github.com/3197044537-lab/circle-groove)
![版本](https://img.shields.io/badge/version-v0.9.0-ffb26b?style=flat-square)
![无后端](https://img.shields.io/badge/纯前端-无需后端-7ff5d0?style=flat-square)
![许可](https://img.shields.io/badge/license-MIT-blue?style=flat-square)

> **在线体验：<https://3197044537-lab.github.io/circle-groove/>**（GitHub Pages，主站；备用线路：<https://circle-groove.surge.sh>）
> —— 打开浏览器就能用，不上传服务器、不需要安装或启动任何东西。源码在 [GitHub](https://github.com/3197044537-lab/circle-groove)。

![CircleGroove：我的音色 + 用上传的音频建的两条音轨（手拨 + 按节拍铺点）](docs/screenshots/17-tone-tracks.png)

---

## 这是什么

- **圆盘 = 一段时间**：左侧列表里的圆盘按顺序播放；每盘是一个发光的圆盘（暂停时单独看一盘，播放时各盘收拢成 3D 圆柱，一圈接一圈）。
- **一圈圆环 = 一条音轨**：每条轨画成一圈发光的多边形 + 功能环；多边形顶点就是节拍点，离圆心越远力度越大。
- **顶点扫到就发声**：播放头（细扫描光针）扫过顶点时，触发这条轨的音色 → 内置的底鼓/军鼓/拍手/闭镲/开镲/嗵鼓/边击等合成鼓，或者**你自己上传的音频**。
- **v0.9 起不做自动识别**：你的音频由你自己决定怎么用——上传后成为你的音色库，建一条轨、自己布点，或者让它按音频里的节拍自己铺满一盘。

| 首页（默认工程 + 我的音色空状态） | 上传一个音色之后 |
|---|---|
| ![首页](docs/screenshots/01-home.png) | ![上传音色之后](docs/screenshots/16-tone-uploaded.png) |

## 现在能做什么（v0.9）

- **我的音色**：顶栏「♫ 上传音色」或左面板「＋ 上传音频」，支持 wav / mp3 / ogg / m4a / flac / aac / webm（浏览器能解码的都行），一次可传多个。
  - 上传的音频会被解码成 22050Hz 单声道 PCM（截**前 1.0 秒**，峰值归一化），进「我的音色」列表，可「▶ 试听」「✕ 删除」；**跨工程保留**，刷新后还在。
  - **＋ 建轨 · 自己布点**：在当前盘新建一条用这个音色发声的空轨 → 在盘上**双击空白处**加点，拖顶点改时机/力度。
  - **♪ 按它的节拍铺点**：检测上传音频里的音头（敲响的时刻），按音频原始时长循环铺满当前盘，直接得到一条有节拍的音轨（没检出明显音头时退化为每拍 1 个点）。
  - 同一个音色可以建多条轨；删掉音色库里的音色不影响已经建好的轨。
- **内置合成鼓**：底鼓、军鼓、拍手、闭镲、开镲、嗵鼓、边击（Web Audio 实时合成）——不用上传也能直接玩。
- **3D 圆盘舞台**：编辑视图（单盘放大）/ 播放视图（圆柱）；拖顶点、双击加点、右键删点、边数增减、整体旋转、镜像、均匀、线段对径。
- **形状库 / 圆盘库 / 自定义形状**：把当前轨存成形状、把整盘存进圆盘库，以后拖进任意圆盘/工程。
- **每盘独立**：每盘可单独调步数（4–128）、时长（拍数）、盘大小、本盘音量；总音量 / BPM（40–240）/ 鼓声开关 / 跟随播放。
- **文件栏**：顶栏下方的「文件」栏把工程分成「📁 我的工程」（手动保存）与「🎵 识别出来的音乐」（历史识别存档，仍可打开）；当前工程有归属文件时编辑会自动写回；`Ctrl+Z / Ctrl+Y` 撤销重做（撤销后解除当前文件绑定，不覆盖存档）。
- **持久化**：工程自动保存在浏览器 `localStorage`（`circlegroove.project.v1`），每次保存到「我的工程」的文件在 `circlegroove.workspace.v1`（含音色库 `tones`），音色 PCM 同时写进工程 `state.samples`。可「导出工程 JSON / 导入工程 JSON」。
- **键盘**：`空格` 播放/暂停 · `↑/↓` 切盘 · `Ctrl+Z / Ctrl+Y` 撤销/重做 · `Ctrl+S` 导出工程。
- **一遍播完即停**（不循环），停在末尾再点播放从头开始。

## 三步上手

1. 打开 <https://circle-groove.surge.sh>（或本地 `npm run preview` 后开 <http://127.0.0.1:4178/>）。
2. 顶栏点「**♫ 上传音色**」，选一段鼓声 / 音效 / 节拍音频（或者不传，直接用左边形状库拖进圆盘，用内置合成鼓）。
3. 在左侧「我的音色」里点「**＋ 建轨 · 自己布点**」→ 在盘上双击空白处加点；或者点「**♪ 按它的节拍铺点**」→ 再点一下 ▶ 播放。

## 本地运行

需要 Node.js 20+（开发时用的是 Node 24）与 npm。

```bash
npm install
npm run dev        # 开发：http://127.0.0.1:5178/
npm run build      # 类型检查 + 产出 dist/
npm run preview    # 预览构建产物：http://127.0.0.1:4178/
npm test           # 单元测试（vitest，85 项）
```

部署就是静态文件：把 `dist/` 放到任何静态托管（GitHub Pages / Cloudflare Pages / Surge / Netlify / 自己的 Nginx）。`vite.config.ts` 里 `base: './'`，因此放在任何子路径都行。

**当前在线地址**：
- GitHub Pages（主站，自动部署）：<https://3197044537-lab.github.io/circle-groove/> —— `.github/workflows/pages.yml` 在每次推送到 `main` 时构建并发布，Pages 已设为 GitHub Actions 模式。
- Surge（备用线路）：<https://circle-groove.surge.sh>。

### 端到端测试（可选）

`scripts/e2e.mjs` 用 Playwright 驱动无头 Chromium 跑完整交互（**v0.9 起不需要任何后端**）：默认打开 `http://127.0.0.1:4178/`，也可用 `CG_URL` 指向线上站点做同条件回归。

```bash
npm i -D playwright-core && npx playwright install chromium
node scripts/e2e.mjs                         # 本地 dist 预览，88 项
CG_URL=https://circle-groove.surge.sh node scripts/e2e.mjs   # 直接验线上
# 可选环境变量：CG_CHROME（浏览器可执行文件）、PLAYWRIGHT_PATH（playwright-core 位置）、CG_SAMPLE（整段音频夹具，没有就跳过相应项）
```

## 数据与隐私

- **全部在浏览器本地**：工程、文件栏、音色库、上传音频的 PCM 都保存在该站点的 `localStorage`；**没有任何服务器、不上传你的音频**，页面运行时不发业务网络请求（只加载站点自身的 JS/CSS）。网站是纯静态托管。
- 清空浏览器站点数据 / 换浏览器 / 用无痕窗口 → 本地内容会丢；重要工程请用「导出」保存 JSON，音色可以重新上传。
- `localStorage` 约 5MB 上限：每个音色 35–59KB（前 1 秒 22050Hz 单声道 PCM16），能放几十个；满了会提示，不会静默崩溃。
- 上传的音频只保留**前 1 秒**作为音色采样，原始文件不保存；循环铺点时用的是你上传音频的原始长度（仅本次会话用于计算铺点）。

## 技术栈与项目结构

TypeScript + Vite + Three.js（3D 舞台、后处理 bloom）+ 原生 DOM/CSS 面板；音频用 Web Audio API（AudioContext 主时钟、程序合成鼓、PCM 采样播放）。无前端框架、无运行时后端。

```
circle-groove/
├─ index.html              页面骨架（顶栏、面板容器、帮助浮层）
├─ src/
│  ├─ main.ts              应用装配：事件处理、文件栏、我的音色（上传/建轨/铺点）、持久化调度
│  ├─ style.css            全部界面样式
│  ├─ core/
│  │  ├─ types.ts          数据模型（ProjectState / Disc / GrooveTrack / SamplePcm / Voice）
│  │  ├─ store.ts          状态仓库 + 撤销/重做 + 编辑操作（加点、边数、旋转、镜像…）
│  │  ├─ music.ts          时间轴（每盘时长、播放头、步进穿越）、limits
│  │  ├─ shapes.ts         内置 10 种形状 + 自定义形状
│  │  ├─ library.ts        形状库 / 圆盘库（localStorage）
│  │  ├─ persist.ts        工程读写与清洗（sanitizeProject）
│  │  ├─ samples.ts        原声采样 PCM16 编解码（PCM↔Float32、base64）
│  │  ├─ tones.ts          v0.9「我的音色」：上传音频→PCM、音头检测、循环铺点、清洗
│  │  ├─ workspace.ts      文件栏数据（我的工程 / 识别出来的音乐）+ 音色库
│  │  └─ analyze.ts        （归档）旧版识别结果→工程的转换函数，界面已不调用
│  ├─ audio/engine.ts      Web Audio：合成鼓、采样播放/试听、上传音频解码、原音频对照
│  ├─ render/scene3d.ts    Three.js：圆盘、功能环、多边形、顶点 sprite、扫描光针、相机
│  └─ ui/panel.ts          左右面板 + 状态栏 + 事件委托
├─ tests/                  vitest 单元测试（core / analyze 归档 / v06 / v09）
├─ scripts/e2e.mjs         Playwright 端到端（88 项）
├─ analyzer/               ⚠ 历史实验（自动识别：beat_this / ADTOF / Demucs），**v0.9 起界面停用**，不参与构建与运行
├─ docs/                   CHANGELOG（开发日志）、video-analysis.md、screenshots/
└─ .github/                CI、GitHub Pages 部署 workflow、Issue / PR 模板
```

## 这一版包含 / 不包含

**包含**：上面「现在能做什么」里的全部；纯静态、离线可用（首屏加载完 JS 后不需要任何网络/后端）；85 项单测 + 88 项 e2e 全过。

**不包含**（v0.9 明确停用 / 未做）：
- ❌ 自动识别（把整首歌自动切成鼓点 / 分轨）：按钮、摘要、本地识别服务都已下线，界面不再调用 `analyzer/`；代码仅作为历史实验保留（其依赖很重，**不要**按它去装 Python 环境，除非你想研究识别）。
- ❌ 云同步 / 账号 / 多人协作。
- ❌ 音高/变速处理：上传的音色按原速播放，不变调、不拉伸；每个音色只保留前 1 秒。
- ❌ 自定义域名（当前是两个免费托管地址：GitHub Pages 主站 + Surge 备用；没有绑定自己的域名）。

## 已知限制

- 内置合成鼓是 Web Audio 现场合成的“电子鼓”，不是真实鼓采样；想要真实音色请上传自己的音频。
- 一个音色在很密的点上连续触发会叠音（如 1 秒采样每 0.1 秒触发一次）——这是连击效果，可以在轨上把点拉疏或调小本盘音量。
- 「♪ 按它的节拍铺点」依据是能量包络的突变（音头）+ 自相关周期估计，不是专业节拍对齐；节奏微弱/长音/纯旋律的音频可能检不出音头（会提示并改为每拍 1 点）。
- 只做了桌面端布局（窄窗口会隐藏右侧面板）；移动端可用但体验一般。
- 无头浏览器/软件渲染下 WebGL 帧率较低；正常桌面浏览器流畅。

## 参与 / 反馈

- 仓库：<https://github.com/3197044537-lab/circle-groove>
- 欢迎提 [Issue](https://github.com/3197044537-lab/circle-groove/issues/new/choose)（Bug 模板 / 功能建议模板）或 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。提交前请跑 `npm test` 与 `npm run build`；改了交互请跑 `scripts/e2e.mjs`。
- 发行版记录：[Releases](https://github.com/3197044537-lab/circle-groove/releases)（v0.9.0）。

## 历史与许可

- 开发日志（v0.1 → v0.9，逐版改了什么，含已停用的自动识别实验）：[docs/CHANGELOG.md](docs/CHANGELOG.md)
- 视频灵感与识别实验记录：[docs/video-analysis.md](docs/video-analysis.md)
- 许可证：[MIT](LICENSE)（可自由使用、修改、分发；可换）。
