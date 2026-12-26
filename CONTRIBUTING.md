# 参与贡献

感谢你愿意改进 CircleGroove！这是一个纯前端的小项目，贡献可以很小：

- **报 Bug / 提建议**：在 Issues 里选「Bug 报告」或「功能建议」模板，写清浏览器、复现步骤、期望结果；能附截图/录屏更好。
- **改代码**：Fork → 建分支 → 改 → 提 PR。PR 描述里写清楚「改了什么 / 为什么 / 怎么验证的」。

## 开发环境

```bash
npm install
npm run dev        # http://127.0.0.1:5178/
npm test           # vitest 单元测试
npm run build      # tsc --noEmit + vite build（必须通过）
```

改了交互（面板、3D 拖动、播放、文件栏、我的音色）的话，请再跑端到端：

```bash
npm run preview                                        # 另开一个终端：http://127.0.0.1:4178/
npm i -D playwright-core && npx playwright install chromium
node scripts/e2e.mjs
```

## 约定（简短版）

- 不做自动识别：v0.9 起识别已停用，界面不再调用 `analyzer/`；不要把识别按钮/服务请求加回来（想讨论可先开 Issue）。
- 音轨音色有两类：内置合成鼓（`voice`）与采样（`sampleId` 指向 `state.samples` 里的 PCM）。`sampleId` 以 `tone-` 开头 = 「我的音色」，以 `obj-` 开头 = 历史识别对象。
- 用户数据只在浏览器本地：不要引入会把工程/音频上传到服务器的逻辑。
- 任何改工程状态的操作都应走 `Store`（这样 `Ctrl+Z` 能撤销），并保持 `persist.ts` 能清洗/迁移旧数据。
- `analyzer/` 是历史实验归档，不在构建/测试链路里；不要把它接回运行时。
- 提交信息用简短中文或英文都行；一个 PR 尽量聚焦一件事。

参与即表示同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。项目采用 [MIT 许可证](LICENSE)。
