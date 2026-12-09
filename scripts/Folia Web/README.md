# Folia Web

把已部署的 Folia 网页前端装进 Scripting 的 WebView 里，**只跑前端、不跑本地后端**。
附带桌面小组件（上一曲 / 播放暂停 / 下一曲）；锁屏、控制中心与灵动岛**用系统原生的媒体面板**
（`MediaPlayer`，媒体类型 = 音乐），不写自定义实时活动。

## 启动流程

没有启动页。`RootView` 直接呈现 `PlayerView`：

```
PlayerView（根 NavigationStack，statusBarHidden）
   ├─ 播放器：全屏 WebView（无状态栏、无 Home 指示条），右上角齿轮进设置
   └─ 设置 sheet：Form + NavigationStack（左关闭 / 中标题 / 右完成）
   ↓ 向下轻扫
最小化到后台，音频继续播（BackgroundKeeper 音频资源 + playback 音频会话）
   ↓ 点小组件 / 运行中脚本列表
回到同一个脚本实例（Script.onResume，页面不重载）
```

`?url=` 可注入地址（会写入设置并直接进播放器）。

首次保存地址时，WebView 还没挂载则由 `boot()` 加载；已挂载则原地 `loadURL`。

## 播放器页与设置页

- 根视图是 `NavigationStack`（`statusBarHidden`、sheet 挂在这里）；`WebViewController` 由
  `usePlayerEngine` 创建并跨重渲染复用。
- 设置页导航栏：左「关闭」+ 居中「设置」+ 右「完成」。
  「关闭」= **退出整个应用**：先经 `playerRuntime.shutdown` 停保活、清空系统 Now Playing、
  dispose WebView，再 `Navigation.useDismiss()` 让 `Navigation.present` 的 promise 结束，
  `main()` 才走到 `Script.exit()`。会断掉正在播放的音乐，所以先弹 `confirmationDialog` 确认。
  标题用 `principal` 而不是 `navigationTitle`，否则会和左侧按钮挤在一起。
- 铰链 `partiallyOpen` 时在设置页给分屏提示（非折叠机也会报 `fullyOpen`，不能据此判断）。
- WebView 的 `ignoresSafeArea` **全放开**（底部也不保留安全区），页面自己用注入的
  `--folia-safe-*` 变量避让。加载/错误提示行用 `overlay` 浮在页面上，不占 WebView 高度。
- 加载 / 错误提示用顶部悬浮胶囊（`allowsHitTesting` 只在报错时开启），不要用底部通栏，否则看起来像黑条。
- 未配置网址时播放器位置显示引导占位视图，设置按钮仍可进入。
- `resyncPlayback()` 已在 engine 中备好：WKWebView 脱离窗口时 WebKit 可能暂停媒体元素。
  若后续改回多页/标签结构，切回播放器时应调用它。

## 全屏怎么做到的

iOS 上「不是全屏」有三个来源，三个都处理了：

1. **模态呈现** — `Navigation.present({ modalPresentationStyle: "fullScreen" })`。
   sheet 呈现时状态栏归宿主页所有，隐藏不掉。
2. **系统覆盖层** — 播放器根 `NavigationStack` 上 `statusBarHidden`。
   这个必须挂在页面根视图，挂在子视图上无效。
3. **WebView 自身** — `<WebView ignoresSafeArea>` 全放开，让 WKWebView 铺满整块屏幕（含底部
   Home 指示条区域）；再注入脚本给页面 viewport 补上 `viewport-fit=cover`，否则 WebKit 会把
   布局视口缩回安全区，出现上下黑边。同时注入 `--folia-safe-top/bottom/left/right`
   （取自 `env(safe-area-inset-*)`），供页面自己按需避让。

## 保活与后台运行

- `SharedAudioSession.configure({ category: "playback" })` + `setActive(true)`：
  WebView 里的 `<audio>` 属于本进程，默认 `soloAmbient` 类别一锁屏就被静音。
- `BackgroundKeeper.keepAlive("audio")`：拿后台音频资源，App 退到后台不被挂起。
- `controller.setSettings({ inactiveSchedulingPolicy: "none" })`：页面离开窗口时 WebKit 不暂停 JS，
  切歌、计时、桥接采样都能继续。
- `Script.enableMinimize()` + `swipeBackBehavior: "minimize"`：向下轻扫只隐藏 UI，不结束脚本实例。
- **音频会话只配置一次**。每 30s 的看门狗只补 `keepAlive`，绝不重跑 `configure()` / `setActive(true)`：
  重配会话会打断 WebKit 的播放管线（元素仍 `paused=false` 但没声音，`keepAlive` 报 `audio-interrupted`）。
- 播放中每 30s 调 `ensureKeepAlive()` 复查 `BackgroundKeeper.getState()`：来电、其他播放器、耳机路线切换都会把音频资源打断，
  只看本地布尔量会误判。音频打断监听在 `ended` 时重新 `setActive(true)`。
- WebKit 在内存压力下会杀掉页面进程，监听 `webContentProcessTerminated` 自动重载。

真机（iOS 18.7）实测：`SharedAudioSession.category` → `playback`；`keepAlive("audio")` → `true`，
`modeStates.audio.status` → `active`，`requested` → `true`；`inactiveSchedulingPolicy` → `none`；
注入后页面 viewport 变成 `width=device-width, initial-scale=1.0, viewport-fit=cover`，
`--folia-safe-top` 等变量可读，`window.__foliaNativeBridge` 为 true。

这三条缺一不可：只开 keepAlive 而没有 `playback` 类别，锁屏照样断音；
只改类别而不开 keepAlive，App 进后台仍会被挂起。

## 文件

入口只做宿主适配，业务逻辑按模块拆分。改 bug 时从职责表直接定位，不要再去大文件里翻。

| 文件 | 职责 |
| --- | --- |
| `index.tsx` | 入口：深链 URL、`Navigation.present`、`Script.onResume` / `Script.exit` |
| `app/PlayerView.tsx` | 播放器页：地址草稿、设置 sheet、关闭确认等纯 UI 状态 |
| `app/usePlayerEngine.ts` | 播放引擎：WebView 生命周期、桥接状态、transport、定时器、系统联动 |
| `app/PlayerChrome.tsx` | 全屏 WebView、加载/错误胶囊、未配置占位 |
| `app/SettingsView.tsx` | 设置表单、运行开关、手动播放控制 |
| `app/audioSession.ts` | 音频会话（只配置一次）+ 后台音频保活与看门狗 |
| `app/webview.ts` | `WebViewController` 配置、注入脚本注册、viewport 重置 |
| `app/nowPlaying.ts` | `MediaPlayer.nowPlayingInfo` / 命令集（锁屏与灵动岛的原生面板） |
| `app/artwork.ts` | 封面下载、模糊背景、主色提取、写入 app group |
| `app/playerRuntime.ts` | 引擎向入口发布的 shutdown / refresh 句柄 |
| `shared/types.ts` | 跨扩展共用的纯数据类型 |
| `shared/storage.ts` | Storage 键、封面路径、设置/播放/命令读写、normalize / format |
| `shared/bridge.ts` | 注入 WebView 的三段 JS（全屏 / transport / 媒体采样） |
| `shared.ts` | 兼容 re-export，旧 `./shared` 导入仍可用 |
| `theme.ts` | 纯函数：封面主色 → accent / 背景 / surface |
| `widget.tsx` | Widget 入口：读快照、按 family 选布局 |
| `widget/parts.tsx` | Widget 通用件：播放/跳曲按钮、进度行、封面背景、毛玻璃 |
| `widget/layouts.tsx` | systemSmall / systemMedium / systemLarge / accessory 布局 |
| `app_intents.tsx` | 三个 `AudioPlaybackIntent`（toggle / next / prev）→ `ScriptSession.request` |
| `live_activity.tsx` | 旧版自定义 Live Activity（当前未启用，保留作参考） |
| `updates.ts` | 上游版本 / 网页可达性检查（当前未接入 UI） |
| `_probe_blur.tsx` | 模糊封面渲染对比探针（调试用） |

## 上一曲 / 下一曲

播放/暂停能直接驱动 `<audio>`，跳曲不行：**队列在网页里**，原生侧不知道下一首是什么。
所以跳曲走网页自己注册的媒体会话处理器：

1. `BRIDGE_TRANSPORT`（`documentStart`，在页面脚本之前）提供 `__foliaToggle()` /
   `__foliaSetPlaying(bool)` / `__foliaSkip(dir)` / `__foliaSeek(seconds)`。
   **故意不**包装 `setActionHandler`：包装会阻止 WebKit 把页面注册的处理器变成系统远程命令目标。
2. 采样时上报 `canNext` / `canPrev`（当前恒为 true），小组件据此画跳曲按钮，
   两者也进入原生侧的变化 key。
3. 点击 → intent → `ScriptSession.request({ action: "next" | "prev" })` →
   `window.__foliaSkip(direction)`：派发 `MediaTrackNext` / `MediaTrackPrevious` 键盘事件，
   再按 `aria-label` / `title` 匹配按钮点击兜底。

intent 只用一套 `AudioPlaybackIntent`——系统把它当传输操作，不会把 App 拉到前台。
锁屏面板那边帮不上忙（见下节）。

脚本没在跑时，命令进 `folia.pendingAction` 队列（最多 4 条），下次进入按序重放；
队列格式兼容旧的单条 `{ action, at }` 形状。

## 锁屏媒体面板

我们只写 **`nowPlayingInfo`**（封面 / 标题 / 歌手 / 进度 / `mediaType: audio`），**不挂 `commandHandler`**；
启动时用 `setAvailableCommands` 声明一次按钮集合，之后由 WebKit 接管。

### 为什么不碰

实测两次（第二次 `commandHandler` 是无条件赋值的，测试有效）：**系统命令从未送到脚本**。
`MediaPlayer.commandHandler` 只把回调存在 JS 侧，没有挂 `MPRemoteCommand.addTarget`；
`setAvailableCommands` 只能改按钮的启用状态，改不了有没有 target。所以：

| 写法 | 结果 |
| --- | --- |
| 不碰命令集 | 系统默认：播放/暂停 + ±10s + 可拖进度条，**稳定可用** |
| `setAvailableCommands([...nextTrack, previousTrack])` | 按钮变上一首/下一首，但**灰的、点不动** |
| `commandHandler = …` 写在最后 | 命令集被恢复成默认，面板又变回 ±10s |

结论：**WebView 播放器在 iOS 上拿不到上一首/下一首的系统控件**。要可点的跳曲，只能靠锁屏卡片
（Live Activity 上的 `LiveActivityIntent` 按钮）。本版没有卡片，所以面板保持系统默认形态。

## 封面与主题色

网页通过 `navigator.mediaSession.metadata.artwork` 给出封面 URL。主脚本检测到 URL 变化时：

1. `UIImage.fromURL(url)` 取图，`preparingThumbnail(600×600)` 缩小，`toJPEGData(0.85)`;
2. 写到 `FileManager.appGroupDocumentsDirectory/folia-artwork.jpg`（**只有 app group 扩展能读**）；
3. `image.dominantColors(6)` 取色盘，`pickAccent()` 按「饱和度 × √占比 × 中亮度权重」选一个
   能当 accent 的颜色（纯按占比会选到灰色背景块），再 `accentFrom()` 把饱和度/亮度提到
   可读区间（灰图退回品牌蓝 `#4C8DFF`）；
4. 存 `folia.artwork = { url, filePath, color }` 到 shared Storage，`Widget.reloadAll()` + 重新发布 Now Playing。

`theme.ts` 是纯函数模块（不碰 Storage/文件/网络），小组件用它把 accent 变成
`background`（accent 摻进 near-black）与 `surface`。`widgetBackground` 直接用
`{ colors: [theme.background, "#0b0b10"], startPoint, endPoint }`。

## 桥接

`bridgeScript()` 拼出 `BRIDGE_FULLSCREEN` + `BRIDGE_TRANSPORT` + `BRIDGE_MEDIA`，在 `documentStart` 注入，做五件事：

1. 补 `viewport-fit=cover` 与安全区 CSS 变量（全屏）。
2. 暴露 `__foliaToggle()` / `__foliaSetPlaying(bool)` / `__foliaSkip(dir)` / `__foliaSeek(seconds)`；
   不包装 `setActionHandler`，避免 WebKit 丢失系统远程命令目标。
3. 劫持 `HTMLMediaElement.prototype.play`，记住真正在播的元素（`window.__foliaMedia`）。
4. 读 `navigator.mediaSession.metadata` 拿标题/歌手/封面。
5. 每秒 + 媒体事件时采样，状态变化立刻上报，否则 5s 节流，经
   `window.webkit.messageHandlers.foliaState` 发到原生。

原生侧节流：shared Storage 5s、Now Playing 5s；播放/暂停立刻 `Widget.reloadAll()`，切歌 15s 节流。

## 已知边界

- 只加载「界面」，登录、歌单、音源接口照旧联网；断网进不去。
- 网页的「本地音乐文件夹导入」依赖 File System Access API，iOS 上不可用。
- 后台保活依赖系统授予的音频资源；被电话、其他播放器抢占时可能短暂中断，恢复后自动重新申请。
  预览/后台进程下 `keepAlive` 会返回 `unavailable / audio-interrupted`，前台正常使用不受影响。
- 小组件的按钮在脚本未运行时只会排队（`folia.pendingAction`），下次进入时执行。
- 跳曲依赖网页注册了 `nexttrack` / `previoustrack` 处理器。当前桥接恒上报
  `canNext/canPrev = true`（按钮总是显示）；网页没注册时设置页手动点会提示
  「网页没有提供上一曲/下一曲」。
- 封面取不到（CORS、防盗链、离线）时小组件退回渐变色占位卡，主题色退到品牌蓝。
- 小组件里的图片：`Image` 用 **无限 frame + `scaleToFill` 会溢出自己的框**（盖住兄弟视图），
  实测只能用有限尺寸（固定或有限 max）+ `clipped`。所以小号小组件是卡片式而不是封面铺底，
  铺底方案在当前渲染器下不可靠。
- 锁屏 / 灵动岛是**系统原生媒体面板**，长什么样由 iOS 决定：能控制的只有媒体类型（音乐）、
  可用命令、标题/歌手/专辑/封面、进度。想要完全自定义的灵动岛 UI 才需要写 Live Activity（本项目不用）。
- 网页会在播放页隐藏鼠标指针、依赖桌面尺寸布局；iPhone 上以「移动布局」呈现，不保证与桌面端一致。
- 折叠屏下的标签栏形态（`tabBarOnly`）以真机实测为准，待确认。
