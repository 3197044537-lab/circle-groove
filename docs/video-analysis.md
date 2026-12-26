# 参考视频拆解与调研记录

## 参考视频

`@七星音乐工作室`《各种类型的鼓点》，68.7 秒，592×1280 竖屏 30fps，AAC 48kHz 单声道。
文件在微信视频目录（`…/msg/video/2026-12/87874d8b12da246880de0fdb59e26a67.mp4`）；抽帧与音频在
`D:\大胖鱼\output\circle-music-plugin\ref\`。

| # | 风格 | 术语 / 出处（画面字幕） | 大致时间 |
|---|---|---|---|
| 1 | HOUSE | four-on-the-floor | 0–7s |
| 2 | REGGAETON | dembow | 7–14s |
| 3 | BOOM BAP | hip-hop | 14–21s |
| 4 | UK GARAGE | 2-step | 21–28s |
| 5 | DRUM AND BASS | — | 28–34s |
| 6 | AMEN BREAK | jungle | 34–41s |
| 7 | BREAKBEAT | James Brown · Funky Drummer | 41–47s |
| 8 | MINIMAL | Snoop Dogg · Drop It Like It's Hot | 47–53s |
| 9 | TRAP | Future · Mask Off | 53–61s |
| 10 | NY DRILL | Pop Smoke · Dior | 61–68s |

## 画面结构

- 圆盘：同心圆 + 十字轴 + 四向刻度短线；最内层工作环上有 16 个步进小点（4/4 的 16 分音符）。
- 每条「音轨」= 一条闭合折线，顶点落在它的击打步进上：4 点成菱形、3 点成三角、5/8 点成多边形、2 点成线段。
- 播放：带拖尾的发光点沿环走；到顶点时顶点放大发光、线条变亮，并出现涟漪圈。
- 每切一个风格：底色、线条配色、多边形组合都换。
- 下方是风格标题 + 术语/出处；再下方是风格缩略图导航。

## GitHub 调研（2026-12-26）

没有找到「识别歌曲 → 自动生成圆形鼓点多边形图 → 可拖点长编辑」的一体化现成项目。可借力的：

- [adrianwedd/orbitr](https://github.com/adrianwedd/orbitr) — 网页环形 16 步复音音序器（多圈、每步增益/概率/微调）
- [glebis/generative-sequencer](https://github.com/glebis/generative-sequencer) — Canvas 径向步进、欧几里得节奏、场景/预设
- [michaelreichmann/Circular_Sequencer](https://github.com/michaelreichmann/Circular_Sequencer) — Max for Live 圆形音序器（思路）
- [MTG/essentia.js](https://github.com/MTG/essentia.js) — 浏览器 WASM 节拍/调性（备选，本次未用）
- [CPJKU/beat_this](https://github.com/CPJKU/beat_this) — 节拍 + 强拍模型（下一步采用）
- [facebookresearch/demucs](https://github.com/facebookresearch/demucs) — 分轨（主人暂不需要鼓件分轨/分轨）
- [CarlSouthall/ADTLib](https://github.com/CarlSouthall/ADTLib) — 自动鼓谱转写（同上，暂不需要）

## 主人确认的设计口径

- 先做**本地可点的静态交互原型**（本仓库 v0.1），满意后再补 Python 识别与开源发布。
- 「圆形滑梯」= 3D：**很多间隔的圆环摞成圆柱**；对**不同的圆盘**分别编辑；每个圆盘是**可调不同时长、可大可小**的盘；
  盘间切换过渡要丝滑（相机 tween + 滑梯巡播）。
- 识别粒度（下一步）：**节拍 + 重音 + 小节线**；引擎：**本地 Python 模型**（beat_this）。

## v0.2 修订（主人的反馈）

- 太亮 → 分层压暗：泛光 0.52→0.30、曝光 1.0→0.92，光晕/盘面/环/线/点逐级调低；最亮归于正在播放的段与刚触发的顶点。
- 「上下拖动视角」→ 右键 / 中键 / Shift+左键拖空白 = 相机与看向点一起沿 Y 平移；左键拖空白仍是旋转；无位移单击圆盘才切盘。
- 「一个圆盘代表一段时间」→ 时间轴按 discs 顺序依次播放：第 i 段时长 = beats×60/bpm，本段走完一圈（一圈 = 这一段时间）自动进入下一段；同一时刻只有一个盘在转；
  顶栏「跟随播放」开启时进入下一段自动切当前盘 + 相机 tween。取代 v0.1 的「所有盘各自同时转 + 滑梯巡播」。
- 「想要的是一些形状而不是风格」→ 左面板「风格模板」换成「形状库」（10 个：三角形/菱形/五边形/六边形/七边形/八边形/五角星/四角星/线段/圆环）；
  可点选加入当前盘，或拖进任意圆盘（落点方向 = 形状第 0 顶点）；形状允许小数步，16 步下仍是正多边形。默认工程的节奏型保留。
- 「第一次点对了但没选对栏目」→ 选中状态单一来源（activeDiscId/selectedTrackId 同一 mutation 里一起改），修掉了模板高亮滞后一帧；点击形状后新轨立即选中并在右面板显示。

## v0.3 修订（主人的第二批反馈）

- 切盘/播放第一个音没出来、正方形四音符只响三个 → `stepsCrossed` + `freshPrevPhase`；刚成为播放盘时从 -1e-6 相位起步（段首 0 步及第一帧已越过的小数顶点补触发）；刚开始播放从上一帧（暂停点/起点）的相位算起。e2e 用 trigger 日志断言 t≈0 与 t≈1.0 的段首 kick。
- 外圈小亮点 → 扫棍（雷达式）：扇尾（渐变）+ 盘心到盘缘的亮棍 + 末端亮点；sweep.rotation.y = -相位角；只在正在播放的盘上显示，暂停冻结，扫满一圈换盘。
- 重复落点/线段选不中 → 线段保持对径联动（拖一端另一端到对面）；其它轨任何落点距离 < 0.02 步即交换；命中规则改为「选中轨优先（22px）否则最近（18px）」。
- 整盘复制已有（⧉ / duplicateDisc），另加 Store.addDiscCopy + 圆盘库（存整盘、点击加入、深拷贝互不影响）。
- 整体旋转 → 轨道属性加「整体旋转」滑条（按增量、一次拖动一步撤销）+ ↺15°/↻15°；保持相对间距/力度。
- 调音色给试听 → engine.previewVoice（force，忽略鼓声开关、不启动时间线）；加形状时也试听默认音色。
- 形状库 + 自定义形状（shapeFromPoints，归一化 u）+ 圆盘库（localStorage circlegroove.library.v1）。
- 轨道属性加「多边形边数 − / ＋ / 变成线段」（setTrackSides，保留起点与平均力度，可撤销）。

## v0.4 修订（主人的第三批反馈）

- 扫棍太亮/不好看 → 改成「低调扫描光针」：柔光梭形渐变贴图（盘心较亮 → 盘缘渐隐）+ 针尖小光点，去掉实心亮条、扇尾与过白 core；
- 上下盘遮挡 → 编辑态 = 单盘视图（只显示当前盘、镜头拉近 EDIT_DIST 7.6），播放态 = 圆柱（全部盘、PLAY_DIST 15.6）；暂停/播放自动在两种视图间 520ms 平滑过渡；
- 切盘延迟 → 高亮状态从重建签名移出（只重建旧/新当前盘）；编辑切盘立即定位；播放段切换 520ms tween；
- 内外拨点冒出很多音 → 盘视觉重建时继承 wasHead/lastPhase/lastStep/stepPulse（不再把编辑重建当成“刚轮到”而补触发整段）；
- 一个形状一个环 + 去掉装饰 → 删盘面/光晕/装饰同心环/圆柱骨架；每条轨画功能环（ring 字段）、颜色=音色色；
- 删调色 → VOICE_COLORS 固定映射（kick 橙/snare 黄/clap 粉/hat 青/openhat 青绿/tom 紫/rim 冷白/none 灰）；Disc.color 固定中性色 DISC_NEUTRAL；
- 每盘独立音量 → Disc.volume（默认 0.85），触发时 level×volume；面板「本盘音量」滑条，拖动节流试听当前盘音色；
- e2e 72 项、单测 61 项全过（含视图/切换零延迟/拨点不补触发/音量只影响本盘等断言）。

## v0.5 修订（主人的第四批反馈：放完即停 / 指针 / 做识别音轨）

- 放完一遍直接停下：scene.animate 检测 `t >= timeline.total` → `engine.finishAt(total)`（停时钟+停音频源），`playing` 置 false 后走 edit 视图；`atEnd` 时 head 取 `total-1e-6`（停在末段末尾，不跳回第一段）；main.togglePlayback 在 `time >= total-0.01` 时先 rewind 再从第 1 段播放；panel.renderStatus 显示「播完」+ 最后一段 + 100%；
- 扫棍 → 细指针：sweep 组 = Line2（盘心→盘缘，active 2.1px/0.85、非 active 1.2px/0.4）+ 针尖小亮点（随 disc.volume 变暗）+ 圆心小点；去掉 beamTex/扇尾/大光点；
- 识别服务 analyzer/（FastAPI 8765）：beat_this File2Beats final0（CPU，权重 D:\大胖鱼\cache\torch\hub\checkpoints\beat_this-final0.ckpt）+ 频谱通量重音（三频带归一化）→ accents[{time,strength,voice,low,mid,high}]；confidence.beat=inlier×(1-min(1,cv×2.2))；warnings：静音/节拍太少/间隔不稳/小节不规律；sha256 缓存 analyzer/cache；/api/health 报 warmup；
- 前端 core/analyze.ts buildProjectFromAnalysis：每 4 小节一盘、按段真实秒数换算 beats（0.01 精度，允许 0.25..32 拍）；前奏盘；steps 自适应 round(beats×2) 夹 8..64；重音落步 round(frac×steps) 按音色归轨（VOICE_RING / VOICE_LABELS / VOICE_ORDER），同轨同步合并取大；空盘留空轨；maxDiscs 24 截断；上限保护段 >32 拍再拆分；
- main.ts：analyzeAudio（FormData 上传 engine.sourceFile；AbortController 取消；成功 store.replace 可 Ctrl+Z 撤销；generatedState 变化自动收起摘要）；panel：顶栏 #btn-analyze、识别摘要卡 note-card（ok/warn）、拍数/步数下拉的「识别段」特殊选项；
- limits：beats 0.25..32（2 位）、bpm 0.1 精度；
- 实测：单测 72/72（含 analyze.test.ts 11 项）；e2e 82/82（含 §17 真服务识别 ref_audio.wav：93.7 BPM / 10 段 / 23 轨 / 235 点 / warn 摘要 / Ctrl+Z 复原）；synth_120.wav：bpm 120.0、downbeats 每 2.0s、63 accents、conf.beat 0.93；ref_audio: bpm 93.7、conf.beat 0、inlier 0.5、280 accents、2.44s、2 warnings。

## v0.6 修订（第五批反馈：识别单个声音对象 + 自命名 + 原声采样 + 顶栏文件栏）

- analyzer/objects.py：每个 accent 截 [time-0.012, 下一击-0.006)（≤0.36s，避免串音）→ 特征 = 12 MFCC（能量加权均值）+ log 质心×2.4 + 谱宽×1.0 + 滚降/8000×1.4 + 平坦度×3.6 + zcr×2.6 + decay×3.0 + logE×0.3 + low/mid/high×2.4（z-score 标准化后）→ KMeans(k-means++, 5 restarts, k=2..8 按轮廓系数选，<0.14→k=1；n>320 取 320 子样本算轮廓) → 合并听感相近簇（|Δlog质心|<0.25 且 |Δdecay|<0.04 且 三带L1<0.28 且 |Δflatness|<0.12）→ 按命中数降序 A.. 命名 role(letter)，role 由簇平均原始特征决定；sample={start:time-0.035, duration:min(0.30,≥0.12)}；输出 objects[] 与 accents[].object。ANALYZER_VERSION=1.1.0；缓存 key 加 -v{version}。
- 实测 objects：synth_120.wav → 3 objects：低沉重击 C 15 hits（kick）、宽频爆点 B 16（snare）、高频短促 A 32（hat），63/63 归位；ref_audio.wav → 3 objects：低沉重击 A 99、高频短促 B 96、中频敲击 C 85，280/280 归位。
- 前端数据：GrooveTrack.sampleId?、ProjectState.samples?{id:{sr,pcm(base64 PCM16 mono)}}（types.ts）；persist sanitize：sampleId 合法 [A-Za-z0-9_-]{1,40} → voice 强制 'none'、color 保留 hex（对象身份色）；普通轨仍强制 VOICE_COLORS[voice]；samples 校验 sr 8000..48000、pcm base64 ≤400000。core/samples.ts：floatToInt16/int16ToFloat/int16ToBase64/base64ToInt16/cutSamplesFromBuffer(buffer, specs, 22050)（线性重采样、峰值归一 0.9、时长 0.08..0.30s）。engine：syncSamples(map)、hasSample、triggerSample(id, gain, force)（走 drumBus，soundOn off 时静音但返回 true）、previewSample、decodedAudio getter；store.subscribe 与 init 调 engine.syncSamples(state.samples)。scene3d：渲染 tColor=track.color；顶点触发 sampleId→triggerSample，否则 trigger(voice)。
- core/analyze.ts：AnalyzerObject 类型、objects 优先成轨（name=obj.name、color=OBJECT_COLORS[oi]、voice='none'、sampleId、ring=ringForRole(role)），无 objects 时回退旧 voice 归类；返回 sampleSpecs；summary.objects。main analyzeAudio：cutSamplesFromBuffer → state.samples → replace。
- panel：采样轨显示「音色 · 原声采样（识别）+ ▶ 试听」，不显示合成音色下拉；提示文案「声音对象轨…从原曲这一击截下的原声采样」；track dot 用 track.color；轨道 meta「原声采样 · N 个顶点」。handlers previewSample/undo/redo（undo/redo 走 main.doHistory：成功后 activeFileId=null 不覆盖文件）。
- 文件栏：core/workspace.ts（WORKSPACE_KEY='circlegroove.workspace.v1'；FOLDERS manual=📁我的工程 / analyzed=🎵识别出来的音乐；WorkspaceFile{id,folder,name,createdAt,updatedAt,source,audioName,bpm,discs,tracks,note,state}；sanitizeWorkspace 逐文件 sanitizeProject、坏条目跳过；makeWorkspaceFile）。main：renderFilebar() 渲染 #filebar（文件夹按钮带数量、当前文件名、＋存到我的工程、展开 .fb-list 条目含元信息/时间/✕删除）、addAnalyzedFile（每次识别新建 analyzed 文件，note=对象数·置信度·⚠·缓存）、saveCurrentToManual（manual 更新/识别文件另存副本/新建）、openWorkspaceFile（store.replace(clone(state))）、deleteWorkspaceFile、scheduleActiveFileSync（订阅里 450ms 防抖写回 activeFile）；index.html #filebar + style.css 样式、.panel top 56→92。
- 验证：vitest 80/80（core 61 + analyze 11 + v06 8）；e2e 91/91（§17 增：对象成轨 3 轨名/全 sampleId/voice none；state.samples 3 个已注册；试听按钮存在且合成 select=0；点试听不报错；识别自动归档 analyzed；展开列表 1 条高亮带 BPM/声音对象/置信度；另存手动；Ctrl+Z 撤回后 note 清空、activeFile null、files=2；再存 manual=2；点开 analyzed 恢复 93.7/10 段且采样注册；reload 后 files=3/active analyzed/engineHas true）。tsc/build 通过、无控制台错误；截图 shots/15-filebar.png、13-analyzed.png（29 轨 253 点、3 对象）。

## v0.7 修订（第六批反馈：“分的太粗了，也没分开，多耗点时间也行至少给整准”）

- 诊断：v0.6 的“击打片段特征聚类”被叠音污染（同一击片段里同时含 kick+hat → 聚成复合对象，不是把声音分开）；且 8 分音符步进（steps=beats×2）会把同轨相近的击打四舍五入合并（253 个顶点 < 280 个重音），看起来“没分开/太粗”。
- 换核：引入 ADTOF（M. Zehren 等；PyTorch 移植 xavriley/ADTOF-pytorch 0.1.0，权重随包 3.6MB，CPU 推理，MDBDrums++ 论文 F1≈88.5%）做真实鼓件转写（GM 35/36 底鼓、38/40 军鼓、45/47/48 嗵鼓、42/44 闭镲、49/51/52 吊镲）。尝试过并放弃的路线：NMF（V≈W·H，KL 散度，rank 8–10、3 restarts；结果同一 hat 被 3 个分量重复捕捉、kick/snare 混在“中低音鼓击/宽频爆响”，时间偏 +30~75ms）与 5 频带独立 onset（合成 snare 低频/hat 宽带泄漏导致跨带污染，无法分开）。NMF 实现保留为 objects.py 的 discover_objects_nmf 回退（ADTOF 不可用时用，并写 warning）；v0.6 KMeans 版本保存在 analyzer/objects_v06_cluster.py。
- 实现：objects.py 新增 _objects_from_adtof(path,duration)（transcribe_to_midi → pretty_midi 读取 → 按 pitch 分组、35ms 内重复合并、hits=[time,velocity/127]、sample=最强一击(start=time-0.035,dur≤0.30)、名字=鼓件中文名 底鼓/军鼓/中嗵鼓/闭镲/吊镲 等、role=给 ringForRole 用的词（低沉底鼓/中频军鼓/中低嗵鼓/高频短促闭镲/高频长鸣吊镲））；_apply_accent_strength 把 hits 与 accents 谱通量强度(±45ms)融合；discover_objects(path,mono,sr,accents,duration) 分发；LAST_ENGINE/LAST_ERROR。analyze.py 调用新签名并写 stats.objects_engine/n_objects + 回退 warning；ANALYZER_VERSION=1.2.0（缓存键 -v1.2.0，旧缓存作废）。
- 依赖：pip 安装 adtof-pytorch（本地 vendor/ADTOF-pytorch_extract/ADTOF-pytorch-main，PyPI 无此包）、librosa 1.0.1、pretty_midi 0.2.11、scikit-learn 1.10.0、numba 0.68.1 等；setup.ps1 增加从 vendor 装 adtof-pytorch；requirements.txt 加 librosa/pretty_midi。
- 步进加密（不再吞击打）：types STEPS_MAX 64→128；analyze.ts steps=clamp(round(beats*4),16,128)（每步=1/4拍=16 分音符）；scene3d stepDots 稀疏（dotEvery=ceil(steps/64)，最多 64 颗；动画 on = stepIdx∈[stepIndex, stepIndex+dotEvery)）；panel stepsOptions 加 96/128；AnalyzeBuildSummary 增 hits（对象击打总次数）；main 摘要行（objects>0 时：“击打 N 次（鼓件转写）→ 落成 M 个顶点（同一盘同一步内重复的合并）；重音检测另计 K 个”）与 toast；状态栏 v0.7。tests 更新：analyze.test.ts（steps 期望 [64,64]、[16,23,27,27]、step 数值）、v06.test.ts（64 步下的 step）、core.test.ts（STEPS_MAX 128、beats 下限 0.25 等早先项）。
- 实测：ref_audio.wav：ADTOF 493 击打 → 闭镲 299 / 军鼓 100 / 底鼓 94（无嗵鼓/吊镲检出），objects_engine=adtof；project 10 段 / 29 轨 / 478 顶点；fresh 分析总耗时 4.65s（含 beat_this）。synth_120.wav：闭镲 63 / 底鼓 17（含 2 误报）/ 军鼓 2（合成 snare 漏检）→ 合成音并非真实录音，模型不适配，仅作冒烟；v06 聚类能对合成真值但真实混音上失败，二者取舍为用 ADTOF。
- 验证：vitest 80/80；e2e 92/92（更新：steps 允许到 128、objects_engine 必须 adtof、轨名∈模型对象名且含真实鼓件名、points=478>300 证明每击保留、击打→顶点数显示在摘要；其余 v0.6 文件栏/采样/刷新断言全过）。tsc/build 通过、无控制台错误；最新截图 shots/15-filebar.png（轨道：闭镲 26 顶点/军鼓 6/底鼓 12，478 顶点）。
- 已知边界：ADTOF 固定 5 类鼓件，不分开镲/闭镲、不细分嗵鼓；拍手/边击可能归军鼓；合成鼓上不准；无 stem 分离（贝斯/人声仍可能干扰）。

## v0.8 修订（第七批：“更细更精准，先做纯音乐的分析，把每个音轨都能分出来”）

- 方向：先分声部再识别（分轨在找击打之前）。新增 analyzer/stems.py：Demucs htdemucs（demucs 4.1.0 已装进 analyzer/.venv；模型权重缓存 D:\大胖鱼\cache\huggingface）→ separate(path) 返回 {drums,bass,other,vocals} 22050Hz mono float32；实测 68.67s 音频：模型加载 11.1s、分离 31.3s（CPU, shifts=1, split, overlap=0.25）；stem rms（44100 stereo）drums 0.1571 / bass 0.0132 / other 0.0445 / vocals 0.0163。
- objects.py 追加 v0.8：_pcm16_b64（PCM16 LE base64，峰值归一到 0.9）、_onset_events（win1024/hop256 log1p(mag*60) 正向谱通量峰：height .20*p97, prominence .10*p97, distance .10s, 能量门限 energy>=.02*e97, 最多 600 个，strength=flux/p95）、_objects_from_stems（drums→写临时 22050 wav→_objects_from_adtof→名字加“鼓 · ”前缀、stem='drums'；bass→'贝斯'/role 中低贝斯/门槛 rms>=.003&share>=.045；other→'伴奏 · 其他乐器'/中频伴奏/同门槛；vocals→'人声'/中频人声/门槛 rms>=.004&share>=.12；每个对象从自己 stem 截 sample_pcm+sample_sr）；discover_objects 分发 v0.8→v0.7 整曲 ADTOF→v0.6 NMF，LAST_STEMS/LS engine='demucs+adtof+onset'。analyze.py 版本 1.3.0；stats.stems/objects_engine；回退 warning 措辞改；app 缓存键 -v1.3.0。
- 前端：AnalyzerResult.objects 类型加 stem/sample_pcm/sample_sr；main analyzeAudio 优先用 result.objects[].sample_pcm 建 state.samples（无则回退 cutSamplesFromBuffer(decodedAudio, sampleSpecs)）；noteFromAnalysis 加 stemLine(result)（“分轨（Demucs）：鼓 N 种（…）+ 贝斯 1 条 + 其他乐器 1 条 · 声部能量 鼓 x% / 贝斯 y% / 其他 z% / 人声 w% · 未检出明显人声”），lines 过滤空行；hits 行文案改“击打 / 音头 N 个”；panel 采样轨提示改“从分离后的这个声部（鼓/贝斯/其他/人声）里截下的原声采样”；状态栏 v0.8；toast 改为“N 个声音对象（鼓件/声部）· K 个击打/音头”。
- 实测（ref_audio.wav，纯鼓点合辑）：6 对象：鼓·闭镲 289、鼓·军鼓 115、鼓·底鼓 94、鼓·吊镲 1、贝斯 293、伴奏·其他乐器 36（合计 828）；工程 10 段 / 47 轨 / 795 顶点；stats.stems {drums .6807, bass .0562, other .1935, vocals .0696}；vocals 7% < 12% → 不出人声轨；6/6 sample_pcm 来自各自 stem 且注册；对象阶段 35.6s（probe；含 Demucs），首次整段约 45–55s，缓存命中秒开。注意 ref 音频无真实贝斯/伴奏 → bass/other 两条轨多为鼓串音残响（摘要/desc 已标能量占比，可按需删轨）。
- 验证：tsc 通过；vitest 80/80；build ✓；e2e 93/93（新增/更新断言：objects_engine=demucs+adtof+onset；objects≥4；stem 非空且含 drums+非鼓声部；withPcm==objects；points 795>500；原有采样/试听/文件栏/撤销/刷新断言全过）；服务 8765 运行 v1.3.0（后台 job pwsh-71e48bab952d490f）。截图 shots/13-analyzed.png（6 对象：鼓·闭镲/军鼓/底鼓/贝斯/伴奏·其他乐器 轨 + 摘要分轨行）。
- 边界：4-stem 模型；仅鼓件细分（ADTOF 5 类），bass/other/vocals 只有起音事件（非音高转录）；other 内乐器不再细分（可下一步 htdemucs_6s 或 stem 内聚类）；人声判定只按能量占比；setup.ps1 未自动装 demucs（需 pip install demucs）。

## v0.9 修订（第八批：“把识别这部分先停掉不做，支持用户自己上传音频节拍做音轨”）

- 识别停用（保留代码）：index.html 顶栏 #btn-analyze 换成 #btn-upload-tone「♫ 上传音色」；新增隐藏 input#file-tone（multiple，audio/*）。main.ts：handlers.analyzeAudio 改为提示停用；getAnalysisNote 返回 null；__CG__ 不再暴露 analyzeAudio/getAnalysisNote/getLastAnalysis；analyzeAudio 函数与 core/analyze.ts 保留但不被界面调用；analyzer 服务 8765 已停（杀进程，job pwsh-71e48bab952d490f completed）。文件栏「识别出来的音乐」保留（旧记录仍可打开），空文件夹提示改为“以前的识别结果存档…”。帮助浮层文案更新。
- 新增 src/core/tones.ts：Tone{id,name,sr,pcm,duration,originalDuration,createdAt}；TONE_SR=22050、TONE_MAX_SEC=1.0、TONE_NAME_MAX=28；newToneId→'tone-…'；toneNameFromFile；sanitizeTone（id /^[A-Za-z0-9_-]{1,48}$/、sr 8000..48000、pcm base64 64..400000）；resampleMono；encodeToneFromBuffer（单声道 22050，截 min(1.0s, 音频长)，峰值归一到 0.9，静音(peak<1e-4)→null）；detectBeatsFromMono（win512/hop128 能量包络正向差分+3 帧平滑；阈值 max(mean+0.35σ, 0.10*max)；minGap 75ms；最多 300 音头；strength=env/max；period：包络自相关 lag 0.2..1.5s 取第一个 r≥0.35 的局部峰）；detectBeatsFromBuffer；tileBeats(times, strengths, loopLength, discDuration, steps)→顶点（level=0.56+0.4*strength 夹 0.35..1；按 loop 时长 L 循环平铺到盘时长 D，越界丢弃，同 step 取大）。
- workspace.ts：Workspace 加 tones: Tone[]（emptyWorkspace 返回 tones:[]；sanitizeWorkspace 逐条 sanitizeTone、重复 id 去重、旧数据无 tones→[]）。持久化在 localStorage circlegroove.workspace.v1。
- engine.ts 新增：decodeFile(file)→Promise<AudioBuffer>（this.ensure()+decodeAudioData，兼容回调/Promise）；auditionSample(sr, pcm, gain)（解码 PCM→AudioBuffer→drumBus 播一次，试听音色库未入工程的音色）；已有 syncSamples(state.samples) 负责工程内采样注册；triggerSample 播放。共用的 global audio buffer 缓存不变。
- main.ts：toneBeats Map 缓存音头；toneById；importToneFiles（decodeFile→encodeToneFromBuffer→名字去重→workspace.tones.unshift→saveWorkspace→toast→panel.render）；toneBeatsFor（从 tone.pcm 经 base64ToInt16/int16ToFloat 重算 detectBeatsFromMono，缓存）；addToneAsTrack(toneId, beatMode)：structuredClone(cur) → next.samples[tone.id]={sr,pcm} → 颜色 OBJECT_COLORS[idx%12] → ring 选未被采样轨占用的候选 [0.9,0.86,0.82,0.78,0.74,0.7,0.94,0.66] → beatMode: tileBeats(times,strengths,originalDuration, disc.beats*60/bpm, d.steps)，若 times<2 → 每拍 1 点(0.86)；建 GrooveTrack{id:uid('tr'),name:tone.name.slice(0,24),color,voice:'none',closed:true,visible:true,points,ring,sampleId:tone.id} → push → next.selectedTrackId → store.replace(next)（可撤销）→ engine.previewSample 若已注册 → toast。handlers 增 getTones/importToneFiles/previewTone/addToneTrack/addToneBeatTrack/removeTone（删音色只删库，不动已建轨）。panel：PanelHandlers 增 getTones/importToneFiles/previewTone/addToneTrack/addToneBeatTrack/removeTone；fileTone 字段 + change 监听；onClick cases upload-tone/preview-tone/add-tone-track/add-tone-beat/remove-tone；左面板顶部新增「我的音色 · 上传的音频」卡片（.tone-card/.tone-item/.tone-head/.tone-name/.tone-meta/.tone-btns）；采样轨按 sampleId 前缀 tone-/obj- 区分展示（我的上传（采样）/原声采样（识别））；轨道列表 meta 我的音色/原声采样；状态栏 v0.9；CSS 追加 .tone-* 样式。
- 测试：tests/v09.test.ts 5 项（命名清洗；encodeToneFromBuffer；detectBeatsFromMono 3 点击→3 音头±0.04s+period≈0.4s、静音/单次；tileBeats step 映射与力度；sanitizeTone/workspace.tones 兼容）。tsc ✓、vitest 85/85、build ✓。
- e2e 改写：删除旧 §17（识别流程/健康检查/137 断言）；新 §17（14 项）：识别入口下线断言（#btn-analyze 不存在、__CG__.analyzeAudio/getLastAnalysis undefined、#btn-upload-tone 与 .tone-card 存在）→ 程序化生成 shots/cg-e2e-tone01.wav（1.6s、3 点击 @0.15/0.55/0.95s、22050 mono 16bit）→ setInputFiles('#file-tone') → tones[0] name 'cg-e2e-tone01' sr 22050 dur 1.0 orig 1.6 pcmLen 58800 → preview-tone 不报错 → add-tone-track：当前盘轨数 3→4、name、sampleId=tone id、voice none、points 0、state.samples 含 tone id、engine.hasSample true、轨道项写「我的音色」→ 右面板无合成 select、有 preview-sample → page.mouse.dblclick(660,560) → 新轨 1 个顶点（step 10 level .37）→ preview-sample → add-tone-beat：轨数 5、同一音色 2 条轨、新轨 steps [1,4,8,14]（盘长 2s，音头 0.15/0.55/0.95 + 第二遍 1.75s）→ 播放 900ms playing/ctx running → 存到我的工程（manual 1 条 tracks 14=allTracks 12+2，bpm 120）→ reload → tones 1/name/pcm、.tone-item 1、manual 1、activeFile 恢复、当前盘 toneTracks 2、samplesInState 含 tone id、engineHas true、上传按钮在/识别按钮不在 → preview-tone → remove-tone → tones 0、itemCount 0、当前盘 toneTracks 2 仍在。识别服务已停情况下 e2e 88/88 全过（原 93 项中 19 项识别相关删除，新增 14 项）。截图 shots/16-tone-uploaded.png / 17-tone-tracks.png / 18-tone-after-reload.png。
- 边界：音色采样截前 1s（更长音频只存前 1s；originalDuration 留原长用于循环铺点）；上传音色按原速播放（不改音高/不拉伸）；「按节拍铺点」用能量包络音头而非真实打拍/节拍对齐；单音色循环触发会重叠（如 1.0s 采样在 16 分音符上每 0.125s 触发 → 叠音），这是预期的节拍器/连击效果；音色库上限受 localStorage 约 5MB（每个 ~35–59KB → 约 60–80 个）。
