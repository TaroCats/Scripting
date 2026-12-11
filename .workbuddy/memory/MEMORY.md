# 项目长期记忆 — Scripting Scripts

## 版本号：不要手动改

`scripts/*/script.json` 的 `version` **由云端 CI 自动递增并提交**。
改动代码时**不要**手动改 `version` 字段，也不要为了"标记版本"而编辑它。
只改功能相关的字段（如 `localizedDescriptions`）；版本交给 CI。

## ⚠️ 改代码前先确认目录（血泪教训 2026-12-11）

**当前状态（2026-12-11 15:20 复核）**：磁盘上只剩 `scripts/Folia In Scripting/` 一个 Folia 脚本目录，它就是真机在跑的目录；`Folia Native Scripting/` 已不存在。容器 `~/Library/Group Containers/group.com.scripting.ios/Documents/.build/` 下也只剩 `Folia Web/`，没有 `Folia Native Scripting/`，也没有 manifest 文件。此前"`Folia Native Scripting` 才是真机目录、In 是旧目录"的记录已过期，别再按它找目录。

- **铁律不变**：动手前先 `ls` 两个候选目录 + 对比容器 `.build-manifest.json` 的 hash 与源码 sha256，以实际存在且 manifest 命中的那个为准，不要凭会话历史里的旧目录名猜。
- 若 manifest / `.build/` 不存在（当前就是），说明源码直跑，改完无需手动编译同步；若存在，新增 `.ts/.tsx` 必须编译 .js 进 `.build/` 并登记 hash（hash = 源码 SHA-256），否则真机 `Module not found`。编译参数见 `2026-12-10.md`。

## 项目结构

- `scripts/Launch/` — 启动台小组件（React/TSX on Scripting App）。详见 `2026-11-18.md`。
- `scripts/Folia Web/` — 全屏歌词播放器 shell：内置 `web/`（Folia Vite 构建产物，约 22MB），用 `app/localServer.ts` 起本地 HttpServer 加载，不再依赖在线站点。音源走用户自建 Navidrome（iOS 上 File System Access API / 在线音源都不可用）。构建流程与踩坑见 `2026-12-10.md`。原生播放三问题（Now Playing/可视化/进度）的真机诊断与 flag 时序修复见 `2026-12-10.md` 末节。
- `scripts/Folia Native Scripting/` — **当前 Folia 工作目录**，双路线播放器（2026-12-11 起）。默认 `renderMode=webview`：WKWebView 加载内置 22MB `web/` 前端做像素级 1:1；`renderMode=canvas`：纯原生 `TimelineCanvas` 歌词墙兜底。两套引擎刻意分名：webview 桥 = `app/nativePlayer.ts`，纯原生 = `app/canvasPlayer.ts`。入口 `index.tsx` 启动时读一次 bootMode，**只初始化对应一套引擎**（否则远控/ScriptSession 冲突），切换模式需重启。路由在 `app/PlayerView.tsx`。详见 `2026-12-11.md`。**关键教训**：纯 Canvas 无着色器/无 getImageData，无法复刻 Folia WebGL 主题；1:1 必须走 WebView——用户明确要 1:1，别再用简化 Canvas 冒充。
- `dts/` — Scripting 运行时类型声明（`global.d.ts` 提供 FileManager 等全局，`scripting.d.ts` 提供组件）。
- 类型检查最快方式（无需安装）：用缓存里的 TS 5.9 `bun x` 编译器——
  `/Users/taro/.bun/install/cache/typescript@5.9.3@@@1/bin/tsc --noEmit -p tsconfig.json`。
  注意 folia-major 的 `node_modules/.bin/tsc` 是 **TS 7**，会因 `baseUrl` 被移除报 TS5102，别用它查本项目。
- 仓库内**没有** `node_modules` / 本地 tsc。若要临时安装：
  ```
  mkdir -p /tmp/tscheck && cd /tmp/tscheck && npm install typescript@5.6.3
  # 写 tsconfig.check.json，paths 映射 "scripting" -> dts/scripting.d.ts
  ./node_modules/.bin/tsc -p tsconfig.check.json
  ```
  已知 3 个既有 `noUnusedLocals` 告警（AppEditor/SharedViews 的 `Spacer`、intent.tsx 的 `presentIntentView`），不是回归。

## Scripting 平台注意点

- `FileManager.readDirectorySync(dir)` 返回**裸文件名**，不是完整路径。
- `FileManager.iCloudDocumentsDirectory` 在 iCloud 未开启时会**抛错**，必须先查 `FileManager.isiCloudEnabled`。
- 只有 `appGroupDocumentsDirectory` 明确「widget 可访问」；`documentsDirectory` widget 不可访问。
- `Fragment` 是全局，不从 `scripting` 导入。
- 组件（`Stepper`/`Picker`）**没有** `disabled` 属性。
- **`NavigationLink` 的 destination 在 push 时被捕获**，父组件 state 变化不会更新已推入页面的 props。任何编辑页必须用本地 `useState` 驱动 UI，否则步进器/选择器看起来"点了没反应"。
- **live sync 只同步 manifest 里已有的文件**：新增 `.ts/.tsx` 不会自动进入 Scripting App 的 `.build`，运行时报 `Module ... not found`。修复：manifest hash = 源码 sha256；`.build/*.js` 用缓存 TS 5.9.3 按 `--target ES2015 --module commonjs --jsx react --jsxFactory createElement --esModuleInterop --allowSyntheticDefaultImports --skipLibCheck --noEmitOnError false` 编译（与 App 编译器产物逐字节一致，已对照验证），复制 .js 并把源文件登记进 `.build-manifest.json`。根治要 `scripting-cli` 双向同步（本机未安装）。**补充（2026-12-11）**：`web/` 静态资源目录同样受 manifest 控制——live sync 首次只同步了 18/59 文件（缺 index.html/main.js/css/avatar/worker），必须把 web/ 下全部文件按 sha256 登记进 manifest 并全量复制到 `.build/web/`，否则 WKWebView 加载失败。改完 script.json 等已登记文件后也要同步 .build 并刷新其 hash。

## Web 端代码调整原则（App 适配优先，2026-12-11）

可以对 Web 端代码进行必要的较大幅度调整，不必严格保留现有实现。该部分代码只是为单独适配 App 的 UI 而维护，因此应以 App 界面与交互适配效果为核心，同时保证改动后的代码结构清晰、可维护性良好。
