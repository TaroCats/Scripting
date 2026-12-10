# Folia Web

把 Folia 网页前端**打包进脚本本地运行**：脚本内置 `web/`（Vite 构建产物），启动时用
Scripting 的 `HttpServer` 在 `127.0.0.1` 起一个本地服务，WebView 加载这个本地地址。
**网页外壳不再依赖任何在线部署站点**；只有音源（Navidrome / 自建服务）与可选 AI 配色需要联网。
附带桌面小组件（上一曲 / 播放暂停 / 下一曲）；锁屏、控制中心与灵动岛用**系统原生媒体面板**，
媒体类型为音乐，锁屏可显示上一曲 / 下一曲并真正切歌。不用 Live Activity 卡片，
避免和原生 Now Playing 面板抢占锁屏空间。

## 音源（重要）

脚本内置的是网页前端，**不含任何音源 API**（网易云 / QQ / 酷狗均未配置，构建时 `VITE_*_API_BASE` 为空）。
iOS WKWebView 也不支持 Folia「本地音乐库」依赖的 `showDirectoryPicker`（File System Access API），
`<input type="file">` 只能导入 m3u 歌单、不能导入音频本体。

**在 iOS 上可用的音源是 Navidrome / 自建 Subsonic 服务**：在 Folia 设置 →「连接与集成」里填
服务器地址、用户名、密码即可，属于运行时配置，无需改构建。局域网或公网可达均可。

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
  「关闭」= **退出整个应用**：`PlayerView` 先把 WebView 换成空占位视图（渲染器不再持有
  controller），60ms 后 `RootView.closeApp()` 调用 `playerRuntime.shutdown()` 停保活、清空
  Now Playing、dispose WebView，然后 `dismiss()` 并**显式 `Script.exit()`**。三个坑：
  WebView 还在屏幕上时 dispose 会报「WebView 已被销毁」；只 dismiss 不 dispose 关闭按钮失效；
  sheet 打开时 dismiss 不保证 `Navigation.present` 的 promise 返回，不显式 exit 就留黑屏。
  会断掉正在播放的音乐，所以先弹 `confirmationDialog` 确认。
  标题用 `principal` 而不是 `navigationTitle`，否则会和左侧按钮挤在一起。
- 铰链 `partiallyOpen` 时在设置页给分屏提示（非折叠机也会报 `fullyOpen`，不能据此判断）。
- WebView 的 `ignoresSafeArea` **全放开**（底部也不保留安全区），页面自己用注入的
  `--folia-safe-*` 变量避让。加载/错误提示用顶部悬浮胶囊（`allowsHitTesting` 只在报错时开启），
  不要用底部通栏，否则看起来像黑条。
- **不要用系统 toolbar 放设置齿轮**：即使 `toolbarBackgroundVisibility="hidden"`，原生导航栏整条
  hit-test 带仍压在屏幕顶部（约 44~56px），会吞掉 Folia 页面左上角返回按钮（`top:14px`）的点击。
  播放器 ZStack 用 `navigationBarVisibility="hidden"` 彻底隐藏原生导航栏，设置改成右上角悬浮
  Button（`ZStack alignment="topTrailing"` + 顶部 `padding:44` 避开刘海）。悬浮按钮只有自身尺寸可点，
  不挡页面顶部其它区域。
- 未配置网址时播放器位置显示引导占位视图，占位视图自带的「去设置」按钮仍可进入。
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
| `app/nativePlayer.ts` | 实验性原生播放：AVPlayer 音源/传输、状态回推、锁屏元数据与命令 |
| `app/nowPlaying.ts` | `MediaPlayer.nowPlayingInfo` / 命令集（锁屏与灵动岛的原生面板元数据） |
| `app/artwork.ts` | 封面下载、模糊背景、主色提取、写入 app group |
| `app/playerRuntime.ts` | 引擎向入口发布的 shutdown / refresh 句柄 |
| `shared/types.ts` | 跨扩展共用的纯数据类型 |
| `shared/storage.ts` | Storage 键、封面路径、设置/播放/命令读写、normalize / format |
| `shared/bridge.ts` | 注入 WebView 的四段 JS（全屏 / transport / 媒体采样 / 会话重注册） |
| `shared.ts` | 兼容 re-export，旧 `./shared` 导入仍可用 |
| `theme.ts` | 纯函数：封面主色 → accent / 背景 / surface |
| `widget.tsx` | Widget 入口：读快照、按 family 选布局 |
| `widget/parts.tsx` | Widget 通用件：播放/跳曲按钮、进度行、封面背景、毛玻璃 |
| `widget/layouts.tsx` | systemSmall / systemMedium / systemLarge / accessory 布局 |
| `app_intents.tsx` | 三个 `AudioPlaybackIntent`（toggle / next / prev）→ `ScriptSession.request` |
| `updates.ts` | 上游版本 / 网页可达性检查（当前未接入 UI） |
| `_probe_blur.tsx` | 模糊封面渲染对比探针（调试用） |

## 本地网页服务与重新构建

- `app/localServer.ts`：启动时在 `127.0.0.1:8899`（被占用则随机端口）起 `HttpServer`，
  把 `web/` 挂到根路径；`/api/lyric-proxy` 用全局 `fetch` 做透传（绕开 CORS），
  `/api/generate-theme*` 与 `/api/segment-lyrics` 返回 501 让前端降级到默认配色；
  其余路径回退到 `index.html`（SPA）。脚本退出时 `shutdown()` 调 `server.stop()`。
- `usePlayerEngine.open()` 不再读 `settings.url`，直接用本地服务地址；`hasUrl` 恒为 true。
  设置页里的「地址」输入框已移除，只保留「重新加载页面」。
- **重新构建前端**（在 `folia-major` 仓库）：
  ```sh
  bun install                                   # 需 Node>=24 特性时用 bun 规避
  FOLIA_NO_PWA=true bun node_modules/vite/bin/vite.js build
  bun dev/build/prepare-scripting-web.mjs       # 删 importmap/多余 HTML，拷到本脚本 web/
  ```
  `prepare-scripting-web.mjs` 会删掉 index.html 里的 CDN importmap——Vite 已把 React/lucide
  等全部打进本地 JS，那段 importmap 是历史遗留，留着会让 WKWebView 首次去请求 aistudiocdn。
  `FOLIA_NO_PWA=true` 关掉 VitePWA（本地场景不需要 service worker，且能绕开 bun 树里
  estree-walker/tailwind 的 require 不兼容），同时开启本地单入口 + 关闭 code-split：
  所有动态 import（含 lucide 按需图标）内联进一个主 JS，避免从本机 HttpServer 加载时
  产生近 2000 次模块请求。Worker / 音频解析器仍是独立文件（必须是独立 bundle）。
- `web/` 约 22MB / **57 文件**（合并前约 1900 文件，其中约 1600 个是 lucide 按需图标）。
  体积不变（图标代码还在主 JS 里，主题歌词图标照常可用），只是请求数大幅下降。

## 原生播放（实验开关）

设置 →「实验 → 原生播放（实验）」默认关闭。开启后由 Scripting 的 **AVPlayer** 真正发声，
Folia 退化为页面 UI；切换会重新加载页面，随时可以关掉回到原来的 Web Audio 路线。

- 引擎：`app/nativePlayer.ts`。`AVPlayer.setSource()` 接受 HTTP(S) URL（Navidrome 的鉴权在 query 里，
  可直接播放）和本地文件路径；`SharedAudioSession.setCategory('playback', …)` 负责后台。
  `MediaPlayer` 只写锁屏元数据与命令集，本身不解码音频。
- 桥：`shared/bridge.ts` 的 `BRIDGE_NATIVE` 提供 `window.__foliaNativeCommand`（页面 → 原生）和
  `window.__foliaNativeState`（原生 → 页面监听者）；`webview.ts` 注册 `foliaNative` 消息处理器。
- 本地音乐：页面把 blob 用 `fetch` 读成字节，按 48 KiB base64 分块送到原生，写入临时目录后交给
  AVPlayer（因此这一步比 Web Audio 路线多一次内存拷贝，真机需验证大文件表现）。
- 降级：原生声音无法回灌 WebView 的 `AudioContext`，所以 EQ、ReplayGain、Automix、分轨调音与
  实时频谱在该路线下停用；歌词/听歌上报/Media Session 由 `scriptingNativePlayer.ts` 里的
  MediaShim 继续驱动，动画改为跟随原生时钟。
- 队列仍在 Folia：锁屏下一曲让原生点击页面自己的跳曲按钮（`window.__foliaSkip`），不另建队列。

## 上一曲 / 下一曲

播放/暂停能直接驱动 `<audio>`，跳曲不行：**队列在网页里**，原生侧不知道下一首是什么。
所以两种入口最终都落到网页自己的播放控件上：

1. **锁屏 / 控制中心**：点上下曲 → WebKit 调用页面注册的 Media Session handler 切歌
   （handler 在 `playing` 后重注册，见「锁屏媒体面板」）。
2. **小组件**：点击 → intent → `ScriptSession.request({ action: "next" | "prev" })` →
   `window.__foliaSkip(direction)` → 按 `aria-label` / `title` / 文本匹配页面按钮点击。
   **不派发合成 `MediaTrackNext` 键盘事件**——合成事件会进入 WebKit 原生命令路径，
   是 widget 连点时 App 崩溃的触发源。

`BRIDGE_TRANSPORT` 暴露 `__foliaToggle()` / `__foliaSetPlaying(bool)` / `__foliaSkip(dir)` /
`__foliaSeek(seconds)`，全部是页面内调用，不包装 `setActionHandler`。
采样时上报 `canNext` / `canPrev`（当前恒为 true），小组件据此画跳曲按钮。
主脚本串行执行 transport 命令、调用前检查 WebView 是否销毁、ScriptSession handler 全程捕获异常，
避免扩展收到 handler 失败后重试形成崩溃循环。

intent 只用一套 `AudioPlaybackIntent`——系统把它当传输操作，不会把 App 拉到前台。
脚本没在跑时，命令进 `folia.pendingAction` 队列（最多 4 条），下次进入按序重放；
队列格式兼容旧的单条 `{ action, at }` 形状。

## 锁屏媒体面板

我们写 `nowPlayingInfo`（封面 / 标题 / 歌手 / 进度 / `mediaType: audio`），周期
`setAvailableCommands` 声明音乐命令集（含 `nextTrack` / `previousTrack`，
**不含** `skipForward` / `skipBackward`，否则就是 ±10s 按钮）。
**不注册 `MediaPlayer.commandHandler`**：remote command 是 macOS 宿主特性，
iOS 上注册它从未收到过命令，只会和 WebKit target 竞争。

按钮形态和 target 在 iOS 上**完全由 WKWebView 的页面媒体会话决定**，原生写入抢不过来；
原生侧只负责把元数据写对并持续重断言。

### 上下曲按钮的关键：handler 注册时机（`BRIDGE_SESSION`）

iOS / WKWebView 只有在音频**真正开播之后**（`playing` 事件）注册的 `nexttrack` /
`previoustrack` handler，WebKit 才会映射成锁屏上下曲按钮；页面加载（React mount）时注册的不认，
退回视频式 ±10s。

Folia 在上游 `src/hooks/useMediaSessionBridge.ts` 注册 `play / pause / previoustrack / nexttrack`
（无 seek handler），但时机是 mount 的 `useEffect`，正好太早。所以注入脚本 `BRIDGE_SESSION`
在首个 `playing` 事件后用**未包装的** `setActionHandler` 重新注册这四个 handler，让 WebKit 拿到活的 target：

- **不包装 / 不改写 `setActionHandler`**：包装原型方法会破坏 WebKit 的命令 target 映射，
  这正是此前「按钮是灰的、点不动」的根因。
- handler 内部复用 `__foliaSkip`（DOM 按钮点击）/ `__foliaSetPlaying`，队列仍在页面里，
  不碰 WebKit 原生媒体键路径（那条路曾导致 widget 跳曲崩溃）。

真机验证（iOS）：重注册后锁屏由 ±10s 变成上下曲按钮，按钮可点、点击真正切歌。

### 为什么元数据要反复断言

WKWebView 在每次媒体事件时重新注册自己的 web/video 媒体会话，把原生命令集覆盖回默认形态，
于是面板可能退化成 ±10s。启动时设一次会在几秒内失效；现在 `publishNowPlaying()` 每次都重设，
1s 的 panelTimer 持续压制。另外 `MediaType.audio` / `MediaPlayerPlaybackState.*` 改用数字字面量
（audio=0 / playing=1 / paused=2 / stopped=3），避免 iOS 上运行时枚举缺失导致对象字面量求值抛错、
被 catch 吞掉使元数据根本没写进去；桥接侧每秒强制 `navigator.audioSession.type = 'playback'`。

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

`bridgeScript()` 拼出 `BRIDGE_FULLSCREEN` + `BRIDGE_TRANSPORT` + `BRIDGE_MEDIA` + `BRIDGE_SESSION`，
在 `documentStart` 注入：

1. 补 `viewport-fit=cover` 与安全区 CSS 变量（全屏）。
2. 不包装 `setActionHandler`，保留 WebKit 把页面处理器映射成系统命令 target 的能力；
   暴露 `__foliaToggle()` / `__foliaSetPlaying(bool)` / `__foliaSkip(dir)` / `__foliaSeek(seconds)`；
   不派发合成媒体键。
3. 劫持 `HTMLMediaElement.prototype.play`，记住真正在播的元素（`window.__foliaMedia`）。
4. 读 `navigator.mediaSession.metadata` 拿标题/歌手/封面。
5. 每秒 + 媒体事件时采样，状态变化立刻上报，否则 5s 节流，经
   `window.webkit.messageHandlers.foliaState` 发到原生。
6. 首个 `playing` 事件后重注册四个 Media Session handler（`BRIDGE_SESSION`，见上节）。

原生侧节流：shared Storage 5s、Now Playing 5s；播放/暂停立刻 `Widget.reloadAll()`，切歌 15s 节流。

## 故障排查记录

- **锁屏只有 ±10s、没有上下曲（已解决）**：根因不是原生命令集覆盖，而是 Folia 在页面加载时
  注册 Media Session handler，时机太早，iOS 不认。A/B 实验（关掉全部原生写入仍是 ±10s）
  把问题锁定在 WebKit 页面会话侧，排除了原生双写竞争。`BRIDGE_SESSION` 改在 `playing` 后
  重新注册 handler，真机确认恢复上下曲且可点、可切歌。详见「锁屏媒体面板」。
- **上下曲按钮灰色不可点（已解决）**：桥接层曾包装 `MediaSession.prototype.setActionHandler`
  供 widget 调用，这破坏了 WebKit 的命令 target 映射。`BRIDGE_SESSION` 用未包装的
  `setActionHandler` 重新注册，target 恢复。
- **注册 `MediaPlayer.commandHandler` 会退回 ±10s（已确认并移除）**：iOS 上 remote command 是
  macOS 宿主特性，注册它从未收到命令，还会和 WebKit target 竞争。原生侧现在只写元数据 + 命令集，
  不注册 handler。
- **元数据没写进去**：`MediaType.audio` / `MediaPlayerPlaybackState.*` 依赖运行时全局枚举，
  若 iOS 上不存在，对象字面量求值时就抛错、被 catch 吞掉。改用数字字面量解决。
- **widget 跳曲导致 App 崩溃**：原 `__foliaSkip` 先派发合成 `MediaTrackNext/Previous` 键盘事件，
  再点按钮；合成事件进入 WebKit 原生命令路径，在页面重载/进程终止时触发崩溃。
  现在只做 DOM 按钮点击；命令串行、调用前检查 `isDisposed`、异常不逃逸到 ScriptSession，
  intent 超时从 4s 提到 8s。
- **点「关闭」提示「WebView 已被销毁」/ 关闭按钮失效 / 关闭后黑屏**：见「播放器页与设置页」
  的关闭流程；必须 WebView 先卸载再 dispose、保留 dispose、显式 `Script.exit()`。

## 已知边界

- 只加载「界面」，登录、歌单、音源接口照旧联网；断网进不去。
- 网页的「本地音乐文件夹导入」依赖 File System Access API，iOS 上不可用。
- 后台保活依赖系统授予的音频资源；被电话、其他播放器抢占时可能短暂中断，恢复后自动重新申请。
  预览/后台进程下 `keepAlive` 会返回 `unavailable / audio-interrupted`，前台正常使用不受影响。
- 小组件的按钮在脚本未运行时只会排队（`folia.pendingAction`），下次进入时执行。
- 跳曲依赖网页注册了 `nexttrack` / `previoustrack` 处理器并在 `playing` 后能被重注册。
  当前桥接恒上报 `canNext/canPrev = true`（按钮总是显示）；widget 点击走 DOM 按钮匹配，
  匹配不到时设置页手动点会提示「网页没有提供上一曲/下一曲」。
- 封面取不到（CORS、防盗链、离线）时小组件退回渐变色占位卡，主题色退到品牌蓝。
- 小组件里的图片：`Image` 用 **无限 frame + `scaleToFill` 会溢出自己的框**（盖住兄弟视图），
  实测只能用有限尺寸（固定或有限 max）+ `clipped`。所以小号小组件是卡片式而不是封面铺底，
  铺底方案在当前渲染器下不可靠。
- 锁屏 / 灵动岛是**系统原生媒体面板**，长什么样由 iOS 决定：能控制的只有媒体类型（音乐）、
  可用命令、标题/歌手/专辑/封面、进度。想要完全自定义的灵动岛 UI 才需要写 Live Activity（本项目不用）。
- 网页会在播放页隐藏鼠标指针、依赖桌面尺寸布局；iPhone 上以「移动布局」呈现，不保证与桌面端一致。
- 折叠屏下的标签栏形态（`tabBarOnly`）以真机实测为准，待确认。
