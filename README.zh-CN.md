<div align="center">

# Resona

**谱面、代码与琴弦，同频共振 — 五线谱 × `alphaTex` 互动练琴 PWA**

[English](./README.md) | 简体中文

[![在线体验](https://img.shields.io/badge/在线体验-resona.honkai.today-2563eb?style=flat-square)](https://resona.honkai.today/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](./LICENSE)
[![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![alphaTab](https://img.shields.io/badge/alphaTab-1.9-f59e0b?style=flat-square)](https://alphatab.net/)
[![PWA](https://img.shields.io/badge/PWA-离线可用-14b8a6?style=flat-square)](https://vite-pwa-org.netlify.app/)
[![Web MIDI](https://img.shields.io/badge/Web%20MIDI-电钢琴直连-8b5cf6?style=flat-square)](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API)

面向移动端与桌面端的免费开源、本地优先（Local-First）钢琴学习应用：集五线谱与 `alphaTex` 字符级双向同步、多点触控复音虚拟键盘、USB 电钢琴双向 Web MIDI、以及类 Synthesia **互动等待模式（Wait Mode）** 于一体，支持离线安装为 PWA。

</div>

---

## 在线体验

直接访问 **[https://resona.honkai.today/](https://resona.honkai.today/)**（支持安装到桌面/手机主屏幕离线使用，HTTPS 环境下可 USB 直连电钢琴）。

---

## 核心特性

### 1. 五线谱 ↔ `alphaTex` 字符级双向同步
- **双向联动定位**：点击五线谱上的任意音符或拍点，编辑器自动高亮并滚动到对应的 `alphaTex` 源码字符区间；点击或移动编辑器光标，五线谱实时高亮同拍的右手/左手声部并即时试听和弦。
- **乐理 HUD 信息栏**：实时显示当前小节与声部（如 `M1·V2`）、和弦标记、音名、时值、调号，以及可切换的 **首调 / 固定调** 唱名与简谱。
- **阅读模式与编辑模式分离**：阅读模式下在手机端轻点同步不会弹出软键盘；切至编辑模式即可使用 **CodeMirror 6** 编辑器，内置自定义 `alphaTex` 语法高亮、实时词法/语法/语义诊断报错和撤销重做。
- **灵活视图**：支持分页 / 横向单行两种排谱模式、`65%–135%` 缩放、可拖拽分屏比例，以及浅色 / 深色双主题。

### 2. 互动「等待模式（Wait Mode）」
- **独立毫秒级音序器**：直接复用双通道 MIDI 与 `SyncIndex` 驱动伴奏与光标，规避反复暂停/恢复重建 AudioWorklet 导致的卡顿、重复预备拍或伴奏延音被生硬截断的问题。
- **分左右手独立判定与错音归属**：支持 **练右手（播左手）**、**练左手（播右手）**、**练双手** 及 **智能跟随静音** 四种策略：
  - **双手模式**下，高音谱表（蓝）与低音谱表（橙）独立追踪——哪只手先按对，对应谱表框立即亮**绿**锁定；哪只手按错，**仅对应那只手的谱表框变红**，互不干扰。
  - 多音和弦支持分键逐个点亮变绿（无需毫秒级同时落键）；自动跳过连音线延音目标；内置提前击键容错窗口、机械防抖、连击/准确率统计，以及遇难和弦一键 **「跳过」**。
- 既支持 USB 电钢琴真手弹奏（Web MIDI），也支持无琴时使用屏幕虚拟琴键或电脑键盘体验。

### 3. 双向 Web MIDI 电钢琴直连（适配 Roland FP-30X 等）
- **MIDI Out（电钢琴直接发声伴奏）**：将未静音的伴奏声部直出至 USB 电钢琴发声（自动静音网页内置音源，保持谱面光标精准同步）。
  - 自动识别 **Roland SuperNATURAL** 系列电钢琴（如 FP-10 / FP-30 / FP-30X / FP-60X / FP-90X、RP/HP/LX/GP/RD 等）并默认切换至 **Channel 4**（真钢琴音源通道），同时自动过滤系统虚拟回环端口（如 `Midi Through`）。
  - **定向零卡音追踪**：停止播放或中途静音单手时，仅对 Resona 自身触发的音符发送 `NoteOff`，绝不掐断琴手真手正在按住的琴键。
  - **踏板防冲突机制**：默认采用 `note-extend` 延音延长模式（避免 `CC64` 指令与真脚踏板互相打架），也支持切换原生 `CC64` 透传；内置 `30%–120%` 力度缩放、测试琶音与一键 **MIDI 紧急止音（Panic）**。
- **MIDI In（真琴按键实时反馈）**：屏幕虚拟键盘实时亮键并显示延音踏板状态，直接驱动等待模式判题；连接无扬声器的纯 MIDI 键盘时，可开启本地音源实时发声。

### 4. 多部钢琴 / 吉他六线谱与乐队混音、分手声道与真实踏板
- **多部钢琴、吉他六线谱与乐队合奏支持**：原生支持多 `\track` 编配的 `alphaTex` 乐谱（双钢琴、四手联弹，以及钢琴 + 吉他六线谱 + 贝斯 + 弦乐 + 鼓组等完整乐队总谱），支持 **「总谱 / 单声部分谱」** 不中断播放一键切换、吉他/贝斯 **`谱+六线 / 仅六线 / 仅五线`** 视图切换、乐器类别标识、独立声部 **静音 / 独奏 / 音量滑块**、每部钢琴独立的 **右 / 左手分手静音**、独立钢琴延音踏板，以及自动避让打击乐通道（`Ch 9`）与鼓组专属试听。
- **真双声道分手静音 / 独奏**：将每部双谱表钢琴在播放层自动拆分为右手与左手独立 MIDI 通道，播放中途可无缝静音/独奏任意声部或单手，同时保持五线谱大括号完整渲染。
- **多声部互动等待模式**：可指定任意一部钢琴作为练习焦点，静音自己要弹的声部、保留其余声部发声，等待模式会自动演奏其他声部伴奏并在你的每个落键处精准停驻等待。
- **真实延音踏板还原**：按轨道独立解析谱面 `Ped. ... *` 记号（双钢琴各自踏板互不串音），采用智能 `NoteOff` 延长（并在同音重复击键前安全截断）并补充标准 `CC64` 事件，让 TinySoundFont 也能发出自然连贯的踏板共鸣。
- **变速、循环、预备拍与节拍器**：支持 `50%–125%` 变速调节、A–B 小节循环，以及零依赖 Web Audio 木鱼预备拍与节拍器（即便使用精简掉 GM 打击乐 Bank 128 的纯钢琴音源也能清脆打拍）。
- **手机端精简底栏**：将高频练琴控件合并为 7 个宽裕按钮（「速度与循环」「声部与等待」两大聚合弹窗），在 360px–390px 窄屏手机上单行排布零溢出。

### 5. 低延迟复音虚拟钢琴键盘
- **32 复音 Web Audio 实时引擎**：直接复用当前已选的 `.sf2` / `.sf3` 音源，通过单力度层剪枝（内存与解码开销降低约 80%）与异步 `decodeAudioData`（iOS Safari 自动回退分片 JS Vorbis 解码）实现极低延迟发声，绝不打断曲谱播放。
- **丰富演奏操作**：支持多点触控和弦、锁屏滑动刮奏（Glissando）、虚拟延音踏板、全音域总览（Fit-All）、智能自动居中，以及电脑键盘直接弹奏。

### 6. 按需乐器音源管理（`.sf2` / `.sf3`）
- **秒开全乐器兜底 + 精选开源音源库**：应用自带 `SONiVOX`（1.3 MB，完整 132 种 GM 音色含吉他/贝斯/鼓组）零下载即开即播，同时精选 5 款开源音源可按需下载并缓存至本地 IndexedDB（`MuseScore 3 纯钢琴 SF3`、`MS Basic 全乐器 SF3`、`FluidR3 全乐器 SF3`、`Abbey Steinway D SF2`、`GeneralUser GS 全乐器 SF2`），也支持导入本地任意 `.sf2` / `.sf3` 文件。打开含吉他/贝斯/鼓等非钢琴乐器的曲谱时自动检测当前音源是否支持全乐器 GM 并支持一键切换，且将 FluidSynth 响度与滤波兼容补丁推广至全部 GM 音色预设。
- **自动兼容修补**：自动修复 TinySoundFont 对立体声采样类型、缺失 `Bank 0 Preset 0` 头部，以及 FluidSynth/MuseScore 衰减与滤波曲线的兼容问题。
- **白名单流式代理**：内置 `/api/soundfont-proxy`（同时提供 Node.js 与 Cloudflare Pages Function 两种实现），支持国内加速镜像与官方源自动故障转移，绕过浏览器 CORS 限制且无需将大体积音源打入前端包。

### 7. 本地文件夹直连 & 远程 Git 曲库源
- **本地文件夹直连（File System Access API）**：在「本地」标签中直接挂载电脑硬盘任意文件夹（包括你的 Obsidian 仓库或个人曲谱目录），递归索引全部子目录下的 `.atex` / `.alphatex` 文件（自动跳过 `.git`、`.obsidian`、`node_modules`），支持外部文件变更检测、改谱**自动写回硬盘**或手动一键写回；不支持该 API 的浏览器自动降级为文件夹批量导入。
- **跨设备无后端 Git 曲库同步（GitHub + 自建 Gitea / Forgejo）**：支持直连公开或私有 **GitHub** 仓库及自建 **Gitea / Forgejo** 实例（含仅内网 / Tailscale HTTPS 可达的私有服务——请求完全由你本机浏览器直发，不经由任何公网服务器）。
- **任意子目录绑定与树形筛选**：支持整库或任意子路径（如 `https://github.com/user/my-music/hoyomix`、`/tree/main/hoyomix` 或 Gitea `/src/branch/main/hoyomix`），1 次递归树请求即可索引全部 `.atex` / `.alphatex` 曲谱，并按子文件夹芯片与关键词即时筛选。
- **按 SHA 增量离线缓存**：基于 Git blob `sha` 持久化缓存至 IndexedDB——未改动曲谱断网秒开零流量，远端更新自动标出「有更新」，支持一键批量离线缓存，且自动保护本地改谱不被静默覆盖。
- **隐私安全**：私有仓库 Access Token 与本地目录句柄均仅存于本机浏览器，不上传服务器，也不会随 JSON 整库备份导出。

### 8. 多格式曲谱导入（MuseScore / MusicXML / Guitar Pro）、本地曲库与无后端分享
- **零依赖外部乐谱导入（练琴向）**：纯前端离线支持直接导入 **MuseScore 3/4 原生工程（`.mscz` / `.mscx`）**、**MusicXML（`.mxl` / `.musicxml` / `.xml`）**、**Guitar Pro（`.gp` / `.gpx` / `.gp5` / `.gp4` / `.gp3`）** 与 **Capella（`.cap` / `.capx`）**，并支持粘贴 MusicXML / `.mscx` 原文。导入预览支持**按声部勾选与 15 旋律通道预警**、**反复记号与跳房子自动展开为线性小节**（保障等待模式与伴奏严格同步）；MuseScore 原生解析保留 `<tpc>` 精确等音拼写、延音踏板、跨谱表（`<staffMove>`）自动归位、Linked 吉他六线谱与 23 件 GM 鼓组。
- **内置 6 首双手独奏曲谱 + 官方 Git 公版曲库**：[`scores/`](./scores) 目录开箱自带 6 首完整双手钢琴独奏 `alphaTex` 曲谱，并预置官方公版 Git 曲库源（[`qrzbing/resona-collections`](https://github.com/qrzbing/resona-collections)，含《卡农 · 双钢琴联弹》等合奏与公版曲目，支持按需懒加载与离线缓存），同时内置「新建空白谱 / 新建双钢琴 / 新建乐队」模板。
- **本地优先存储与备份**：基于 IndexedDB 持久化存储曲谱、收藏、笔记与偏好设置（自动降级 `localStorage`），支持整库 JSON 导出与恢复（合并或覆盖）。
- **无缝衔接 Obsidian Tab Flow**：支持导入/导出独立 `.atex` 文件（可在 Obsidian 笔记中通过 `![[曲谱.atex]]` 嵌入）与 `.md` 文件（无损保留 ` ```alphatex ` 代码块上下的文字与指法笔记；单个 Markdown 含多段谱子时支持勾选批量导入）。
- **纯前端无后端分享链接**：使用浏览器原生 `deflate-raw` + Base64URL 将曲谱与可选笔记压缩编码到 URL Hash（`#s=1.<payload>` 或内置曲短链 `#p=<presetId>`），无需任何后端数据库；支持一键复制链接、复制 Markdown 链接、系统原生分享与链接预览一键保存到本地曲库。

---

## 快捷键说明

### 阅读模式全局快捷键
| 按键 | 功能 |
| --- | --- |
| `Space`（空格） | 播放 / 暂停（同样控制等待模式启停） |
| `←` / `→` | 上一小节 / 下一小节 |
| `↑` / `↓` | 播放时调节音量（±10%） |

### 电脑键盘弹奏（虚拟琴键）
在阅读模式下展开虚拟键盘且未打开侧边抽屉时，可直接用电脑键盘多键复音弹奏：

| 音区 | 对应按键 |
| --- | --- |
| 低八度白键（`C3`–`B3`） | `Z` `X` `C` `V` `B` `N` `M` |
| 中央八度白键（`C4`–`E5`） | `A` `S` `D` `F` `G` `H` `J` `K` `L` `;` |
| 中央八度黑键（`C#4`–`D#5`） | `W` `E` `T` `Y` `U` `O` `P` |

---

## Web MIDI 兼容性与 Roland FP-30X 说明

Web MIDI 需要运行在 **安全上下文**（`https://` 或 `http://localhost`）中。

| 平台与浏览器 | Web MIDI 支持 | 说明 |
| --- | --- | --- |
| Windows / macOS / Linux — Chrome、Edge、Firefox | 支持 | 使用 USB 数据线直连电钢琴，并在浏览器弹窗中授予 MIDI 权限 |
| Android — Chrome、Edge | 支持 | 通过 USB OTG 转接线直连电钢琴 |
| iOS / iPadOS — Safari（WebKit） | 暂不支持 | 苹果 WebKit 尚未开放 Web MIDI API；读谱、音源切换、触控虚拟琴键与触控等待模式均可正常使用 |

> **Roland FP-30X / SuperNATURAL 提示**：Roland 电钢琴内置的 SuperNATURAL 旗舰钢琴音色在外部 MIDI 输入时默认监听 **Channel 4**（Channel 1–3 为普通 GM2 伴奏音色）。Resona 会自动识别 Roland 设备并默认将 MIDI Out 设为 Channel 4，同时采用 `note-extend` 延音策略，避免与你真脚踩延音踏板时发生冲突。

---

## 快速开始

### 环境要求
- **Node.js 18+**（推荐 Node.js 20+）及 `npm`

### 1. 克隆与安装依赖

```bash
git clone https://github.com/qrzbing/resona.git
cd resona
npm install
```

> **关于字体与音源资源**：`@coderline/alphatab-vite` 插件在 `dev` 和 `build` 时会自动从 `@coderline/alphatab` 引入 Bravura 乐谱字体与默认 `sonivox.sf2`，无需手动配置。推荐的精简版 `musescore-piano.sf3`（14.4 MB，MIT 协议）默认通过 Cloudflare R2 CDN 分发（见 `src/data/soundfontCatalog.json` 中的 `cdnUrl`），并支持自动回退至 `/api/soundfont-proxy` 与上游镜像。

### 2. 本地开发、类型检查与构建

```bash
# 启动 Vite 开发服务器（支持局域网访问，内置 /api/soundfont-proxy 中间件）
npm run dev

# TypeScript 类型检查
npm run typecheck

# 生产环境构建（产物输出至 dist/）
npm run build

# Vite 本地预览
npm run preview
```

### 3. 本地独立 Node 生产服务器（含音源代理）

```bash
npm run build
HOST=127.0.0.1 PORT=4173 node server.mjs
```

`server.mjs` 提供 `dist/` 静态资源服务、SPA 路由回退、哈希资源长缓存以及白名单 `/api/soundfont-proxy` 接口（若环境配置了 `http_proxy` / `https_proxy` 会自动走代理拉取上游镜像）。

---

## 部署指南

### Cloudflare Pages（推荐）

仓库已内置 Cloudflare Pages Function（[`functions/api/soundfont-proxy.js`](./functions/api/soundfont-proxy.js)），部署即可免费获得全球 HTTPS（满足 PWA 安装与 Web MIDI 安全上下文要求）和边缘零缓冲音源代理。

**方式一：Git 仓库自动部署（Cloudflare 控制台）**
- **构建命令**：`npm run build`
- **构建输出目录**：`dist`

**方式二：Wrangler CLI 手动部署**
```bash
npm run build
npx wrangler pages deploy dist --project-name=resona
```

---

## 项目结构

```text
resona/
├── functions/
│   └── api/soundfont-proxy.js   # Cloudflare Pages Function：白名单音源流式代理
├── public/                      # PWA 图标与可选自托管音源资源
├── scores/                      # 内置双手钢琴 .atex 预置曲谱
├── server.mjs                   # 独立 Node.js 生产服务器
├── soundfontProxy.mjs           # Node.js 音源代理核心（供 Vite dev 与 server.mjs 共用）
├── vite.config.ts               # Vite + alphaTab + vite-plugin-pwa 构建配置
└── src/
    ├── App.tsx                  # 应用主状态协调器（同步、音频、MIDI、等待模式、抽屉）
    ├── types.ts                 # 全局 TypeScript 类型定义
    ├── components/
    │   ├── TopBar.tsx           # 顶栏：曲库入口、音源、MIDI、笔记、分享、模式与主题切换
    │   ├── ScorePane.tsx        # alphaTab 五线谱渲染器与分左右手等待模式高亮层
    │   ├── SyncBar.tsx          # 乐理 HUD（小节、和弦、音名、首调/固定调唱名与简谱、左右手源码芯片）
    │   ├── TextPane.tsx         # CodeMirror 6 alphaTex 编辑器（语法高亮与实时诊断）
    │   ├── PianoKeyboard.tsx    # 多点触控/电脑键盘虚拟钢琴与等待模式绿/红反馈
    │   ├── PracticeBar.tsx      # 移动端精简 7 键练琴底栏（「速度与循环」「分手与等待」聚合弹窗）
    │   ├── LibraryDrawer.tsx    # 本地曲库管理、.mscz/.mxl/.gp/.md/.atex 导入导出、Git/本地目录源与备份
    │   ├── MidiDrawer.tsx       # Web MIDI 收发配置、Roland Ch 4 识别、踏板策略与紧急止音
    │   ├── SoundFontDrawer.tsx  # 精选开源音源目录下载与本地 .sf2/.sf3 导入
    │   ├── NotesDrawer.tsx      # 单曲 Markdown 说明与指法笔记抽屉
    │   └── ShareSheet.tsx       # 纯前端无后端分享链接与 Markdown 链接生成器
    ├── data/
    │   ├── db.ts                # IndexedDB 持久化（曲谱、偏好、音源缓存）与降级兜底
    │   ├── presets.ts           # 内置预置曲谱注册表与新建空白模板
    │   ├── soundfontCatalog.json# 精选开源钢琴音源目录与镜像配置
    │   └── soundfontCatalog.ts  # 音源目录辅助函数与内置 SONiVOX 元数据
    └── engine/
        ├── alphatexSync.ts      # alphaTex AST → 字符/拍/音符双向同步索引构建
        ├── handAudio.ts         # 双声道左右手 MIDI 拆分与真实延音踏板 NoteOff 扩展
        ├── waitMode.ts          # 独立毫秒级互动等待模式音序器与分声部判题引擎
        ├── webMidi.ts           # Web MIDI 控制器（定向 NoteOff、Roland 识别、MIDI In 解析）
        ├── livePianoAudio.ts    # 32 复音 Web Audio 实时钢琴合成器（含压限器与延音踏板）
        ├── livePianoPruner.ts   # SF2/SF3 单力度层剪枝器（大幅降低实时键盘内存占用）
        ├── livePianoDecoder.ts  # 原生 decodeAudioData + iOS 分片 JS Vorbis 解码回退
        ├── metronomeAudio.ts    # 零依赖 Web Audio 木鱼预备拍与节拍器
        ├── soundfontCompat.ts   # SF2/SF3 校验、TinySoundFont 兼容修补与多镜像下载器
        ├── musicTheory.ts       # 调号解析、首调/固定调唱名与简谱换算、音高工具
        ├── markdownCodec.ts     # .md / .atex 解析与 Obsidian 无损导出编解码
        ├── scoreImport.ts       # MusicXML / Guitar Pro / Capella / MuseScore 统一导入与反复展开管线
        ├── zipReader.ts         # 零依赖 ZIP Central Directory 解析与 DecompressionStream 解压
        ├── mscz/                # 原生 MuseScore 3/4 (.mscz/.mscx) 解析、跨谱表/踏板/TAB/鼓组与 alphaTex 发射器
        ├── shareLink.ts         # deflate-raw + Base64URL 分享链接编解码器
        ├── gitSource.ts         # GitHub / Gitea / Forgejo 仓库解析、树索引与增量拉取引擎
        └── localDirSource.ts    # File System Access API 本地文件夹扫描、读取与写回引擎
```

---

## 技术栈

- **前端框架**：React 19、TypeScript 5.8、Vite 6
- **打谱与音源引擎**：[`@coderline/alphatab`](https://alphatab.net/) 1.9 + `@coderline/alphatab-vite`
- **代码编辑器**：CodeMirror 6（`@codemirror/state`、`@codemirror/view`、`@codemirror/language`、`@codemirror/lint`、`@codemirror/commands`）
- **离线与本地存储**：`vite-plugin-pwa`（Workbox）、`idb`（IndexedDB）
- **音频与硬件接口**：Web Audio API、Web MIDI API、原生 `CompressionStream` / `DecompressionStream`
- **图标库**：`lucide-react`

---

## 致谢与第三方资源

- **[alphaTab](https://alphatab.net/)** — 五线谱排版渲染、`alphaTex` 解析器与 TinySoundFont 合成器。
- **[Bravura](https://github.com/steinbergmedia/bravura)** — Steinberg Media Technologies GmbH 出品的 SMuFL 音乐符号字体（SIL Open Font License 1.1）。
- **[SONiVOX EAS SoundFont](https://android.googlesource.com/platform/external/sonivox/+/refs/heads/master)** — 随应用附带的轻量兜底音源（Apache License 2.0）。
- **按需下载的精选开源音源**（不打包在 Git 仓库中）：
  - **MuseScore General / MS Basic / FluidR3 Mono** — MIT 协议（MuseScore / S. Christian Collins）
  - **Abbey Steinway D** — Free / Creative Commons（SoundFonts4U）
  - **GeneralUser GS** — Free / Open License（S. Christian Collins）
- **内置示例曲谱**（`scores/*.atex`）— 原曲创作归属 HOYO-MiX，由「梅特纳的萍卡美娜」改编/制谱，仅作开源免费个人练琴与学习交流使用。

---

## 开源协议

本项目源码基于 [MIT License](./LICENSE) 开源；上述第三方乐谱字体、开源音源与示例曲目均各自保留原有协议与署名。
