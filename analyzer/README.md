# CircleGroove Analyzer（本地识别服务）

> **v0.9 起：界面已停用自动识别** —— 顶栏不再有「✦ 识别音轨」按钮、前端不再调用本服务、8765 服务已停止。`analyzer/` 代码与依赖保留在此仅供以后回退或参考；现在由前端「我的音色」让用户上传音频做音轨（见根目录 README v0.9）。下面的说明仍适用于直接运行本服务（`python analyze.py a.wav out.json` 或 HTTP API）。

给前端顶栏「✦ 识别音轨」按钮用的本地 Python 服务：对一首音频做 **节拍 + 小节线 + 重音（鼓点）** 分析，前端再把它变成可编辑的圆盘工程。

- **分轨（v1.3.0 起，`stems.py`）**：**Demucs `htdemucs`**（CPU）把整曲拆成 4 个声部 `drums / bass / other / vocals`（输出 22050Hz 单声道给后续分析；68s 音频分离约 31s，首次加载模型约 11s，权重缓存在 HF 缓存目录）。之后鼓声部 → ADTOF 鼓件转写（名字前缀 `鼓 · `）；`bass` / `other` / `vocals` → 起音检测（log 谱通量峰 + 能量门限，最小间隔 0.1s、最多 600 个音头），各成一条轨（`贝斯` / `伴奏 · 其他乐器` / `人声`）。声部能量占比写入 `stats.stems`；`vocals` 只在占比 ≥ 12% 时输出（纯音乐标「未检出明显人声」）；`bass` / `other` 门槛 4.5%。每个对象的 `sample_pcm`（PCM16 单声道 22050Hz base64，0.30s）**从它自己的 stem 截取**（`sample_sr` 同）。`stats.objects_engine = "demucs+adtof+onset"`。失败时回退：整曲 ADTOF（v1.2）→ NMF（v1.1）。
- 节拍 / 小节线：**beat_this**（PyTorch 模型 `final0`，CPU 推理）
- 重音（onset）：对数压缩谱通量，三个频带各自归一化后求和找峰
- **鼓件转写（v1.2.0 起为默认，`objects.py` → `adtof-pytorch`）**：ADTOF（Zehren 等；在真实音乐录音上训练，MDBDrums++ F1≈88.5%；权重 3.6MB 随包，CPU 推理）输出 GM 鼓件与每次击打：35/36 底鼓、38/40 军鼓、47（及 45/48）嗵鼓、42 闭镲、49（及 51/52）吊镲类。`objects[]` 里每个鼓件一个对象：`name` = 鼓件名（底鼓/军鼓/中嗵鼓/闭镲/吊镲…），`hits[]` = 它的每一次击打（时间 + 与实测重音强度融合后的 strength），`sample` = 代表一击（最强的一下，前端从原曲截 0.3s 作采样），`desc` 写明 GM 音色、次数、平均力度。**同时刻的不同鼓件分别落在各自对象**（不会再把 kick+hat 合成一个“复合声音”）。
  - v1.1 的 NMF 声源分解保留为 `discover_objects_nmf` 回退：ADTOF 不可用/无结果时自动启用，并把原因写进 `warnings`。
  - v1.0/1.1 的 KMeans 听感聚类（`objects_v06_cluster.py`）是历史备份，不再使用：它被叠音污染会把两种声音聚成一个复合对象。
  - `voices`（kick/snare/hat…）仍保留在 `accents[].voice` 里，仅作兼容；前端用的是 `objects`。
- 可信度：按拍间隔的落点比例与变异系数算 `confidence.beat`，按小节长度规律算 `confidence.downbeat`；不稳时在 `warnings` 里说明

## 首次安装

```powershell
cd analyzer
powershell -ExecutionPolicy Bypass -File setup.ps1 -Python "C:\path\to\python.exe" [-Proxy http://127.0.0.1:7890]
```

- 会在 `analyzer/.venv` 建独立虚拟环境（Python 3.12）：先装 CPU 版 torch / torchaudio，再装 `requirements.txt`（beat-this、fastapi、uvicorn、numpy、scipy、soundfile…）
- 首次推理会自动下载 beat_this 的权重 `final0.ckpt`（约 81MB，放到 `TORCH_HOME` 下的 `torch/hub/checkpoints/`；本机是 `D:\大胖鱼\cache\torch\...`）。权重不在本仓库里。
- 不装这个虚拟环境也能跑前端：只是「识别音轨」按钮会提示连不上服务；手工编辑、播放不受影响。

## 启动

双击 `start.bat`，或：

```powershell
cd analyzer
powershell -ExecutionPolicy Bypass -File start.ps1        # 默认端口 8765
# 等价： .venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
```

- 服务启动后会**后台预热模型**（约 17–20 秒，CPU）；预热期间 `/api/health` 的 `warmup` 是 `loading`，`warmup=ready` 就能识别
- 打开 http://127.0.0.1:8765/api/health 可看状态
- 前端默认请求 `http://127.0.0.1:8765`；要换地址可在页面加载前往 `window.__CG_ANALYZE_API__` 写新的 URL
- 前端界面在 `http://127.0.0.1:4178`（`npm run preview`）或 `5178`（`npm run dev`）

## 用法（在 CircleGroove 里）

1. 顶栏「♫ 音频」选一首本地音频（或拖进窗口）
2. 顶栏「✦ 识别音轨」→ 按钮变成「识别中… 点此取消」（再点一次 = 取消，工程不会动）
3. 完成后：
   - BPM 直接替换为识别值（0.1 精度，可以是 93.7 这样的小数）
   - 按小节线把歌切成多个圆盘：每 4 个小节一盘，**每盘拍数按该段真实秒数换算**（小节不等长也成立，可以带小数）；第一小节之前若有前奏 → 一个「前奏」盘（不放点），保证时间轴 0 秒 = 音频 0 秒
   - 每盘步数自适应（每步 ≈ 半拍，8 分音符；范围 8–64）
   - 每个重音按时间落进所在盘的步里，再按猜出的音色归轨：`底鼓 kick / 军鼓 snare / 拍手 clap / 闭镲 hat / 开镲 openhat / 嗵鼓 tom / 边击 rim`（没出现的音色不建轨；没有重音的段保留空盘 + 一条空轨）
   - 同一轨落在同一步的重音合并成一个顶点（取力度更大的）；顶点力度 = 音色基准环 + (strength − 0.5) × 0.14
   - 左上角出现「识别结果」摘要：BPM、置信度（节拍/小节/拍点命中率）、段数/轨数/点数的统计、以及所有 ⚠ 警告
4. 识别结果只是一份**初版**：可以直接拖顶点微调；`Ctrl+Z` 撤回整次识别回到识别前的工程；摘要右上角 ✕ 只收起摘要不改工程；对工程做任何修改后摘要会自动收起（它不再对应当前工程）

## HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | `{ok, name, version, model, model_loaded, warmup, warmup_error}` |
| POST | `/api/analyze` | `multipart/form-data`，字段 `file`（音频文件；wav/mp3/flac/ogg/m4a… ≤120MB）。返回分析 JSON |
| POST | `/api/analyze?fresh=1` | 忽略缓存强制重算 |

返回 JSON（`analyzer/cache/<sha256前16位>.json` 里是同一份）：

```jsonc
{
  "ok": true, "engine": "beat_this+spectral", "model": "beat_this final0", "version": "1.0.0",
  "duration": 68.672,
  "bpm": 93.7, "bpm_raw": 93.7,          // 折到 70..180 的 BPM / 原始中位数间隔 BPM；找不到节拍时为 null
  "beats": [0.6, 1.0, ...],               // 拍点（秒）
  "downbeats": [0.6, 2.94, ...],          // 小节线（秒）
  "accents": [                            // 谱通量重音（兼容字段；v1.2 起对象轨来自 ADTOF 鼓件，不再由它分组）
    {"time": 0.264, "strength": 0.801, "voice": "snare", "low": 0.005, "mid": 0.599, "high": 0.396}
  ],
  "objects": [                            // v1.2：ADTOF 鼓件转写，每类鼓件一个对象
    {
      "id": "obj-0", "letter": "A", "role": "高频短促闭镲", "name": "闭镲", "count": 299,
      "hits": [{"time": 0.25, "strength": 0.74}, ...],                 // 这个鼓件的每一次击打（前端 → 轨道顶点）
      "sample": {"start": 33.115, "duration": 0.3, "source_time": 33.15, "strength": 0.79},  // 代表一击：原曲哪一秒起、多长（前端截成 PCM 存进工程）
      "desc": "ADTOF 鼓件转写 · GM 42 · 299 次击打 · 平均力度 0.79",
      "features": {"pitch": 42, "hits": 299, "velocity_mean": 0.79, "strength_mean": 0.66}
    }
  ],
  "stats": {"n_objects": 3, "objects_engine": "adtof", ...},
  "confidence": {"beat": 0.0, "downbeat": 0.0, "beat_inlier": 0.5},
  "warnings": ["节拍间隔不太稳定（可能是变速、切歌或自由节奏）——BPM 只是参考，分段请留意", "..."],
  "stats": {"n_beats": 120, "n_downbeats": 35, "n_accents": 280, "voices": {"snare": 167, "kick": 108, "hat": 5}, "rms": 0.1663, "peak": 1.012},
  "cached": false, "cache_key": "10cf8f24cae78cd3", "server_seconds": 2.44
}
```

- 缓存按「上传文件的 sha256 前 16 位 + 分析器版本」存 `analyzer/cache/<key>-v1.1.0.json`；同一首歌第二次识别直接读缓存（`cached: true`）；算法升级后旧格式缓存不会被误用（旧缓存文件可手动删除）
- 音长、采样率等以服务端实际读到的为准

## 命令行（不经 HTTP）

```powershell
.venv\Scripts\python.exe analyze.py "D:\path\song.wav" out.json
```

生成合成样本并回归（120 BPM、4/4、8 小节：kick 在 0/2 拍、snare 在 1/3 拍、hat 八分音符）：

```powershell
.venv\Scripts\python.exe make_test_audio.py tests\synth_120.wav 120 8
.venv\Scripts\python.exe analyze.py tests\synth_120.wav tests\synth_120.result.json
```

本机实测（CPU）：
- 参考视频抽音轨 `ref_audio.wav`（68.672s）：`bpm 93.7`、`confidence.beat 0`、`beat_inlier 0.5`、280 个重音；**ADTOF 鼓件转写 493 次击打 → 3 种鼓件：`闭镲` 299、`军鼓` 100、`底鼓` 94**（`stats.objects_engine = adtof`）；整段分析（beat_this + 重音 + ADTOF）4.65s。这条音轨节奏不规律（拍间隔 0.1–2.64s），服务如实给两条 ⚠ 警告并标成提醒样式。前端把它落成 10 段 / 29 轨 / 478 个顶点（盘内同一步重复的合并：493→478）。
- `tests/synth_120.wav`（16.5s 合成鼓，非真实录音）：ADTOF 检出 `闭镲` 63、`底鼓` 17（含 2 个闭镲误报）、`军鼓` 2（合成军鼓被漏检）——模型是为真实录音训练的，此文件只作冒烟。`bpm 120.0`、`confidence.beat 0.93`、63 个重音仍正常。
- 直接调试声音对象（不经过 HTTP/节拍模型）：`python tests/objects_probe.py <音频.wav>`（打印 `engine=demucs+adtof+onset`，或回退 `adtof` / `nmf`；耗时约 40s/68s 音频）。
- v1.3 分轨实测（`ref_audio.wav` 68.672s，纯鼓点合辑）：`stats.stems = {drums: 0.6807, bass: 0.0562, other: 0.1935, vocals: 0.0696}`；对象 6 个：`鼓 · 闭镲` 289、`鼓 · 军鼓` 115、`鼓 · 底鼓` 94、`鼓 · 吊镲` 1、`贝斯` 293、`伴奏 · 其他乐器` 36（共 828 个击打/音头 → 工程 795 个顶点、47 条轨）；`vocals` 7.0% < 12% → 不出人声轨。注意这条音轨没有真正的贝斯/伴奏，`bass`/`other` 两条轨主要是鼓的串音/残响（能量占比已写在摘要，仅供判断；真实编曲的纯音乐里才有意义）。
- 依赖：`demucs 4.1.0`（PyPI，连带 julius/safetensors/huggingface-hub 等）；`htdemucs` 权重首次联网下载到 HF 缓存（本机 `D:\大胖鱼\cache\huggingface`，约 80MB）。`setup.ps1` 不会自动装 demucs，需要 `pip install demucs`。

## 已知限制

- **ADTOF 的类别固定为 5 类真实鼓件**（底鼓 / 军鼓 / 嗵鼓 / 闭镲 / 吊镲类；本实现把 35/36→底鼓、38/40→军鼓、45/47/48→嗵鼓、42/44→闭镲、49/51/52→吊镲）。它不区分开镲/闭镲，不细分嗵鼓高低，不分离贝斯/人声/拍手/边击（拍手、边击常会被归到军鼓）。想要更细的类别需要鼓 stem 分离 + 更细的声学分类或换多类别转录模型。
- 代表一击（采样）取该鼓件力度最大的一击，前端截 0.3s 作为该轨音色；如果那一击同时叠着别的鼓，采样里也会带一点（原声采样，不做净化）。
- ADTOF 的 velocity 输出是常数（100/127），力度起伏来自与谱通量重音强度的融合；`strength_mean` 见 `features`。
- 没有变速检测 / 变拍子检测；节拍间隔不稳时只给警告，盘边界仍按小节线秒数换算。
- 模型在 CPU 上：beat_this 启动预热 ~17–20s；ADTOF 首次调用会加载 librosa（数秒）；之后一首 1 分钟歌约 4–5s。长歌（>10 分钟）未实测。
- 依赖：`beat-this`（首次联网下权重 ~81MB）、`adtof-pytorch`（权重随包 3.6MB）、`librosa`、`pretty_midi` 等；见 `requirements.txt` / `setup.ps1`。
