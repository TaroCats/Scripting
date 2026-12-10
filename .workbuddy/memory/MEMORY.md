# 项目长期记忆 — Scripting Scripts

## 版本号：不要手动改

`scripts/*/script.json` 的 `version` **由云端 CI 自动递增并提交**。
改动代码时**不要**手动改 `version` 字段，也不要为了"标记版本"而编辑它。
只改功能相关的字段（如 `localizedDescriptions`）；版本交给 CI。

## 项目结构

- `scripts/Launch/` — 启动台小组件（React/TSX on Scripting App）。详见 `2026-11-18.md`。
- `scripts/Folia Web/` — 全屏歌词播放器 shell：内置 `web/`（Folia Vite 构建产物，约 22MB），用 `app/localServer.ts` 起本地 HttpServer 加载，不再依赖在线站点。音源走用户自建 Navidrome（iOS 上 File System Access API / 在线音源都不可用）。构建流程与踩坑见 `2026-12-10.md`。原生播放三问题（Now Playing/可视化/进度）的真机诊断与 flag 时序修复见 `2026-12-10.md` 末节。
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
