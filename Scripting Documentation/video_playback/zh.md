`VideoPlaybackController` 可在 iOS/iPadOS 17+ 和 macOS 14+ 的主 App 脚本中播放本地文件和 HTTP(S) 媒体。使用 `VideoPlaybackPlayer` 显示画面和内置控制层，或使用 `VideoPlaybackView` 搭配自己的控件。视图显示期间保留控制器，用完后等待 `dispose()` 完成。

Mac 上的播放器和队列共用系统播放、原生解码和重封装三种后端。切换到其他 App 时，可见窗口中的视频继续播放。可以用鼠标或触控板单击、双击、拖动或捏合缩放，屏幕亮度由 macOS 控制。应用内迷你播放器显示在脚本窗口内。系统画中画是否可用取决于当前播放源，可以通过 `getPictureInPictureState()` 查询。下文的 `ExternalDisplayContent` 和 RealityKit 联动目前适用于 iOS/iPadOS。

## 打开与控制

```tsx
import { VideoPlaybackPlayer, VideoPlaybackView } from "scripting"

const player = new VideoPlaybackController()
await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
await SharedAudioSession.setActive(true)
await player.open("/path/movie.mkv")
await player.play()
// 在组件内渲染：
// <VideoPlaybackPlayer controller={player} title="My movie" />
```

`open(source, { backend?, decoder?, headers?, audioOutput?, startTime?, buffering?, resumeCache?, remuxFallbackKey?, externalAudio? })` 准备媒体，默认不自动播放。支持本地路径、`file:` URL 和 HTTP(S) URL；文件访问遵循脚本的文件权限。请求头有数量和大小限制，不得包含控制字符。

续播可定位的媒体时，直接把保存的位置以秒传给 `startTime`。`open()` 完成时已准备好目标位置，调用 `play()` 开始播放。省略或传 `0` 时从头准备。指定的时间须为有限非负数字，已知媒体时长时须短于时长。

```ts
async function resumePlayback(source: string, savedPosition: number) {
  await player.open(source, { startTime: savedPosition })
  await player.play()
}
```

- `backend: "auto"` 对普通媒体使用原生播放，对不带自定义请求头的 HLS 使用系统播放，对支持的 HDR 源使用系统或转封装输出；已声明的 Profile7 双层源使用原生重建。DASH 和自定义请求头使用原生路径。通过 `mediaInfo.backend` 查看实际路径。
- `backend: "native"` 请求原生解码与输出。`decoder` 可选 `"auto"`、`"hardware"`、`"software"`。请求硬解但设备无法提供时会报错。对兼容的 8 位 4:2:0 隔行 H.264 或 MPEG‑2，`"auto"` 可在软件解码后用 GPU 去隔行。使用 `"software"` 可在 CPU 上解码和去隔行。App 进入后台时原生播放暂停。
- `backend: "system"` 请求系统解码和输出。支持的 Matroska 视频和单层杜比视界 Profile5（包括 MP4）可自动使用转封装，此时 `mediaInfo.backend` 返回 `"remux"`。自动播放也使用这条 Profile5 适配路径。`backend: "remux"` 将 H.264/HEVC 视频保留在有容量限制的本地 HLS 窗口中，兼容的 AAC/AC3/EAC3/ALAC 和不超过 24-bit 的 FLAC 音轨保持压缩码流；其他支持解码的音轨（包括 TrueHD/DTS）转换为 48 kHz 立体声 AAC。音轨不变时，跳转到已生成且可定位的分片会直接复用当前窗口。跳到窗口外或切换音轨时，会按原片时间重新准备分片。系统和转封装路径要求 `decoder: "auto"`。自定义请求头由原生/转封装支持，显式系统播放会拒绝请求头。

转封装在打开片源或需要重建分片时会先准备一个有容量限制的初始片段窗口。准备时间取决于关键帧间隔和读取速度；后续码率监测不会额外扫描整部影片。在前台且未使用画中画或外部播放时，确认由后续码率峰值引起的失败或持续停顿可触发自动重建，每次打开媒体最多恢复两次。恢复期间可能短暂缓冲，会保留最新的播放或暂停意图、速率及轨道选择；用户跳转、停止或更换媒体优先。播放仍在前进时，仅有警告不会中断播放。网络或 TLS 失败、不支持的格式及资源超限不会通过这种方式重试。高码率内容能否持续流畅播放仍取决于设备和片源。

可传入 `nfs://192.168.1.10/movies/clip.mkv` 这类 NFSv3 文件地址，通过原生后端打开有读取权限的 MKV 或 MP4。服务器需要导出文件所在目录并允许客户端读取。此类文件支持 `startTime` 和 `seek()`。服务器使用指定的 NFS 与挂载服务端口时，可在地址中传入 `nfsport` 和 `mountport` 查询参数。设备需要允许 App 访问本地网络。运行示例时，填入 NFS 地址，留空请求头、独立音频地址和缓存 ID，然后点「Play URL」。

也可用 `smb://192.168.1.10/movies/clip.mkv` 打开共享中的 MKV 或 MP4。在 `open()` 中单独传入 `smbCredentials: { username, password, domain }`，域或工作组可省略。运行示例时，在独立字段填写凭据。对于可协商 SMB 签名的共享，原生后端支持从保存位置打开和拖动定位。

用 `player.open(url, { backend: "auto", remuxFallbackKey: versionId })` 可让 App 优先尝试转封装。适用于 H.264/HEVC、AAC/AC-3 或无音轨的 HTTP(S) 直连 MKV。为每个文件版本提供稳定的标识，播放地址变化时继续使用同一个标识，文件变更时换新标识。标识里请勿放凭据。分片输入超限时，App 可从当前或指定位置切到原生。原生打开成功后，同一脚本在本次 App 运行期间再次打开同一标识，会直接用原生。已有分片内的定位仍走转封装。直播、杜比视界和需要保留 E‑AC‑3 的片源沿用相应后端设置。切到原生时采用自动解码和立体声 PCM。

使用 `play()`、`pause()`、`seek(seconds)`、`stop()` 和 `dispose()`。`stop()` 后可重新打开媒体；`dispose()` 后不可再用。重播已经结束的原生媒体时，先跳到零秒再播放。`playbackRate` 范围为 0.25–4，`volume` 为 0–1，`muted` 独立控制静音。请按脚本的音频策略配置共享音频会话。

`player.liveSeekableRanges` 提供系统 HLS 直播、原生 HLS EVENT 直播，以及已启用本机回看的原生 HLS 直播当前可定位的区间。区间与 `position` 使用相同的媒体秒数，包含起点，到终点前结束。窗口尚未可用时数组可为空，其他片源返回 `null`。调用 `await player.seekToLive()` 回到当前直播位置，并保留播放或暂停状态。

用 `{ backend: "native" }` 打开 HTTP(S) EVENT 清单。播放器读到新增条目后，可定位区间随之延长。直播结束时，`duration` 会更新为最终时长，`liveSeekableRanges` 返回 `null`，新增片段仍可拖动定位。

在 `open()` 中传入 `{ backend: "native", liveHistoryBytes: 128 * 1024 * 1024 }` 启用本机回看，适用于 H.264 视频和 AAC 音频的 HTTP(S) 滑动 fMP4 HLS。额度以整数个字节指定，上限为 512 MiB，且须容纳一个关键帧区间。省略 `resumeCache`，沿用默认 `startTime`。回看使用打开时选择的 AAC 音轨。暂停期间继续采集，停止或换源后释放缓存。`seek(seconds)` 或 `play()` 返回 `livePositionUnavailable` 时，可在最新区间内选位置，或点「返回直播」。在示例中打开「Native HLS live rewind」，点「Play URL」，再使用进度条和「返回直播」。

如果系统 HLS 直播曾提供可回看窗口，播放出错后可以再调用 `seekToLive()`。播放器会重新打开同一地址，进入最新直播窗口，保留原来的播放或暂停意图。重连后以新窗口和媒体时间为准。

使用 native 后端播放远程滑动 HLS 直播时，播放失败后也可调用 `seekToLive()`。播放器沿用原地址和请求设置进入最新窗口，并按最后一次播放或暂停操作继续。返回的位置属于新时间线，可能从零开始。

用 `await player.setLoopRange({ startTime: 2, endTime: 5 })` 重复播放已打开的本地视频区间。区间包含起点，到终点前结束，至少 0.25 秒且须在片长以内。开启后定位到起点，保留原播放或暂停状态。通过 `player.loopRange` 读取当前区间。传入 `null` 后从当前位置继续常规播放。拖动进度、切换音轨或选择系统后端的内封主字幕会解除循环。系统播放时，如需切换字幕可见性或将已选内封字幕替换为外部字幕，请先解除循环。支持系统直放，以及 AAC 音轨或无音轨的部分原生 H.264 视频。原生循环要求区间压缩数据能放进播放器的准备额度。

原生播放受支持的 H.264 文件时，短距离跳转可复用附近已缓冲的媒体。控制器沿用现有的 `seek()` 用法和续播行为。

`play()` 表示请求播放；准备足够数据时可能先进入 `buffering`。通过 `state` 或状态事件判断是否已经实际开始播放。用 `playbackRequested` 判断是否已请求播放，让用户在缓冲或跳转时仍能按暂停。

用 `buffering` 设置何时开播以及向前预读多久。播放器可以先显示首帧，等到有足够的媒体数据后再开始播放。

| 选项 | 默认值 | 行为 |
| --- | --- | --- |
| `preferredForwardBufferDuration` | 3 | 用媒体秒表示的就绪目标。原生和转封装播放用它判断开播或断供恢复时机。 |
| `maxBufferDuration` | 30 | 用媒体秒表示的预读上水位。原生和转封装播放在缓冲低于一半或需要补足起播数据时继续读取。 |
| `fastStart` | `false` | 让原生和转封装在首次开播和跳转后使用较少的媒体储备。播放中断供后仍按常规目标恢复。 |

原生播放不可定位的 HTTP(S) MPEG‑TS 流时，如果流在初始单个节目中声明了一条 H.264 或 HEVC 视频轨以及一条或多条 AAC 音轨，`fastStart` 也可以缩短打开时的检查。这类流报告的帧率可能为空。打开时使用 `await player.open(url, { backend: "native", buffering: { fastStart: true } })` 即可启用。

两个时长都须为正有限数，首选时长不能大于上水位。2× 播放时，6 秒媒体约能观看 3 秒。原生和转封装播放在前台手动暂停后可继续预读，受预读水位和临时存储限制。`bufferedUntil` 表示当前位置之后连续可播放的区间末端，可能短于已下载数据覆盖的范围。系统后端只使用 `preferredForwardBufferDuration` 作为偏好，自行管理读取和存储。可通过 `mediaInfo.backend` 确认实际后端。

`Range` 和 `If-Range` 由播放器设置。

符合条件的文件在读取中断后可从第一个缺失字节续读，每次中断最多重试两次。文件版本改变或响应偏移不符时，读取会报错。`error` 事件的 `readError` 可包含阶段、FFmpeg 错误码、HTTP 状态、字节偏移及脱敏后的 FFmpeg 消息。例如 `Stream ends prematurely` 表示响应在声明长度前结束。部分错误没有对应的日志行。

可读取 `state`、`position`、`duration` 和 `mediaInfo`；时长可能为 `null`。通过 `on("state" | "progress" | "ready" | "ended" | "seeked" | "tracks" | "error" | "overlayError" | "interaction", callback)` 订阅事件，每次订阅返回取消函数。进度是定期通知，不是逐帧回调。请等待异步操作并处理错误；被后续操作取代的打开/跳转，以及释放后的操作会拒绝。系统跳转无法完成时会拒绝操作，不会一直等待；请先处理错误再重试。

对于已识别的视频源，系统无法播放其视频轨时会拒绝打开。前台可见的 system/remux 播放持续推进却没有首帧时，会报告错误。暂停准备、未挂载视图、后台音频和外部播放不会被当作缺少画面。

### 用独立音轨播放视频

`await player.open(videoURL, { externalAudio: { source: audioURL, offset: 0.25 } })` 将第一条视频轨和第一条外部音轨作为同一个媒体项播放。播放位置和总时长以视频为准。偏移单位为秒，默认值为 0。正值延迟音频，负值跳过音频开头。音轨未覆盖的区间保持静音。偏移导致两条轨道完全不重叠时会报错。

使用系统兼容、时长固定的本地文件或 HTTP(S) 媒体。任一本地来源都需要文件访问权限。传入 `backend: "auto"` 或 `backend: "system"` 都使用系统播放，解码器和音频输出保持默认。此组合无法使用已缓存的片源及 `resumeCache`。组合只包含所选视频和外部音轨，因此不提供内封字幕和章节。队列仍可选中并打开此类媒体，提前准备时返回 `false`。

远程视频的请求头传给 `headers`，远程音轨的请求头传给 `externalAudio.headers`。使用自定义请求头的那条 URL 须支持 HTTP 分段读取。播放器负责 `Range` 和 `If-Range`。带请求头的地址仅支持同源跳转。

在 DEMO 中填写 **Video URL** 和 **Separate audio URL**，留空缓存 ID，再点 **Play URL**。视频请求头和 **Audio Authorization** 均按需填写。可暂停并拖动进度，也可调整偏移后重新播放。

### 播放隔行 H.264 视频

播放最高 1920 × 1088 的受支持 8-bit SDR 隔行 H.264 视频时，可使用 `backend: "native"` 和 `decoder: "software"`。播放器按解码帧标记的场序显示，改善运动画面的连贯性。逐行画面保留原有帧率。

### 硬件播放 H.264 MPEG-TS

播放受支持的 Annex-B H.264 MPEG-TS 时，调用 `await player.open(source, { backend: "native", decoder: "hardware" })`。此模式覆盖最高 1920 × 1088、逐行、8-bit SDR、视频范围、画面无重排的 Constrained Baseline 视频，支持本地文件和可用的 HTTP(S) 源。硬件解码能力取决于设备。

### 保存本地视频片段

打开受支持的本地视频，然后调用 `await player.exportClip({ filePath, startTime: 1, endTime: 4 })` 将指定范围保存为 MP4，保持当前播放位置。系统后端支持可直接写入 MP4 的视频。原生和转封装后端的格式与所选音轨要求同下文的本地录制。请选择现有可写目录中的新文件名，传入绝对路径。保存需要文件访问权限，返回的路径可直接打开或分享。

起止时间使用原视频的秒数。保存期间可继续播放或拖动。成品保留能够写入的源轨道，播放音量、倍速、控件和外加字幕不写入文件。换源、停止或销毁播放器会取消尚未完成的导出。每次使用一份本地来源。

在 DEMO 中使用任一本地片段按钮打开受支持的视频，填写起止秒数，再点 **Save MP4 clip to Documents**。

### 在播放时录制片段

打开受支持的本地视频，在目标位置调用 `await player.startClipRecording()`。原生和转封装后端支持 MP4 或 MKV 中的 H.264，也支持 `hvc1` MP4 或兼容 MKV 中的 SDR HEVC。HEVC MKV 须在容器内提供视频参数集，且仅包含单层画面，录制期间的压缩包不重复携带参数集。成品保留选中的 AAC、AC‑3 或 E‑AC‑3 音轨，也可录制无音轨视频。对 HEVC，录制起点所在的画面组须从不带前导画面的关键帧开始。保存的 HEVC 片段为 `hvc1` MP4。

录制跟随媒体时间，暂停后恢复播放即可继续。拖动、切换原生或转封装音轨、启用 A–B 循环或播放到结尾时，已录制部分会封存。通过 `player.clipRecordingState` 读取状态，或用 `player.on("clipRecording", ({ state }) => …)` 订阅变化。

调用 `await player.finishClipRecording(filePath)`，把录制范围保存到一个新的绝对 `.mp4` 路径。保存失败会保留录制范围，便于重试。`player.cancelClipRecording()` 可丢弃录制或取消尚未完成的保存。停止、关闭或换源前请先保存。原生和转封装录制只从本地文件保存选中的原始音画。保存完成前请保留源文件。除了成品空间，原生和转封装录制还需要最多 64 MiB 的临时磁盘空间用于保存录制范围和所需参考帧。文件权限要求和本地片段导出相同。

在 DEMO 中分别点 **Open local video for native recording**、**Open local video with remux** 或 **Open local video for clip export** 试用各后端。点 **Start clip recording**，播放一段后点 **Save recording to Documents**。录制过程中可试着暂停或拖动。

## 复用已下载的数据继续播放

打开远程 MKV 或 MP4 时，传入 `resumeCache: { directory, maxBytes }`，可在 `stop()`、`dispose()` 或下次运行脚本后复用已下载的源文件字节。Native 和 remux 共用这些字节。`directory` 是 Documents 下已存在的绝对路径，脚本应给每个账号下的每个片源分配独立目录。`maxBytes` 必填，单位为字节，须为正安全整数。续播缓存有独立的字节额度，可以跨播放会话保留。

同一片源始终用同一个目录，签名更新时也一样。旧签名和旧版本占用同一额度。换签名后从零命中开始。同一请求再次打开时，播放器先通过有效的 HTTPS Range 响应核对文件版本，再复用已缓存的区间。缺少的部分从网络读取。缓存优先保留播放点附近和容器索引，其余通常按最久未用淘汰，正在读取的区间受保护。同一目录被并发打开时，若新会话传入的额度和现有会话不同，新会话会按普通方式播放。

播放期间，native 和 remux 可以在还有可读缓存时发出下一段缺失区间的 Range 请求。播放器读取这段数据时，会在 `maxBytes` 额度内将它保留给下次续播。

脚本保存 `player.position`，下次 `open()` 时通过 `startTime` 传入。`getResumeCacheStatus()` 可查看 `enabled`、`hit` 或 `bypassed`，以及磁盘命中和网络读取的源文件字节数。省略 `resumeCache` 时播放器不会碰缓存目录。片源不支持、目录不可用或权限被拒绝时会继续普通播放。续播缓存仍需要联网核对片源。离线播放请使用持久文件或离线 API。

脚本决定何时清理目录。先等所有使用该目录的播放器完成 `stop()` 或 `dispose()`，再用 `FileManager` 删除这个片源的专用目录，下次使用前重新创建。在可运行示例中填入视频 URL 和 **Resume cache ID**，播放几秒后点 **Stop and save position**，再用相同 URL 和 ID 播放。点 **Check resume cache** 可查看复用的字节数。

## 格式与输出

原生路径包含 MP4/MKV/MOV/WebM 解封装、H.264/HEVC/AV1/VP9 视频以及 AAC/AC3/EAC3/TrueHD/DTS/FLAC/ALAC/Opus/Vorbis/MP3 音频，实际可用性取决于流配置和资源限制。HTTP(S)、HLS 和 DASH 是不同的输入路径。格式名称不代表任意编码档次、损坏文件、DRM 内容或输出设备都能播放。

原生后端还支持下列文件和编码组合。`decoder` 保持默认的 `"auto"`，也可以选择 `"software"`。在 DEMO 中点 **Choose media**，选择本地文件即可试播和拖动进度。

| 文件格式 | 视频 | 音频 |
| --- | --- | --- |
| AVI（`.avi`） | MPEG‑4 Part 2 | MP3 |
| AVI（`.avi`） | Motion JPEG | 16 位 PCM |
| MPEG 节目流（`.mpg`、`.mpeg`） | MPEG‑1 或 MPEG‑2 | MP2 |
| MXF（`.mxf`） | MPEG‑2 4:2:2 | 24 位 PCM 立体声 |
| MXF（`.mxf`） | ProRes 422 HQ | 24 位 PCM 立体声 |
| MXF（`.mxf`） | DNxHD 或 DNxHR HQX | 24 位 PCM 立体声 |
| QuickTime（`.mov`） | DNxHR HQX | 24 位 PCM 立体声 |
| QuickTime（`.mov`） | QuickTime Animation（24 位 RGB） | 16 位 PCM 立体声 |
| Matroska（`.mkv`） | FFV1 10 位 4:2:2 | 24 位 PCM 立体声 |
| DVD 视频文件（`.vob`） | MPEG‑2 | LPCM 或 AC‑3 |
| 未加密的本地 DVD 镜像（`.iso`） | MPEG‑2 | AC‑3 |
| 未加密的本地 DVD 目录（`VIDEO_TS`） | MPEG‑2 | AC‑3 |
| MPEG 传输流（`.ts`） | H.264 | LATM 封装的 AAC‑LC |
| 蓝光传输流（`.m2ts`） | H.264 | LPCM 立体声或 5.1 声道 |
| 未加密的本地蓝光镜像（`.iso`） | H.264 | AC‑3 |
| 未加密的本地蓝光目录（`BDMV`） | H.264 | AC‑3 |
| FLV（`.flv`） | H.264 或 Sorenson Spark（FLV1） | H.264 搭配 AAC，FLV1 搭配 MP3 |
| FLV（`.flv`） | On2 VP6 | Speex |
| ASF（`.wmv`、`.asf`） | Windows Media Video 7（WMV1） | Windows Media Audio 1（WMA1） |
| ASF（`.wmv`、`.asf`） | Windows Media Video 8（WMV2） | Windows Media Audio 2（WMA2） |
| ASF（`.wmv`、`.asf`） | Windows Media Video 9（WMV3） | Windows Media Audio 2（WMA2） |
| ASF 或本地分片 MP4（`.ism`） | VC‑1 | WMA Pro |
| WebM（`.webm`） | VP8 | Opus |
| Ogg（`.ogg`、`.ogv`） | Theora | Vorbis |
| 3GP（`.3gp`） | H.263 | AMR-NB |
| RealMedia（`.rm`、`.rmvb`） | RV30 或 RV40 | Cook |

纯音频片源也可以使用原生播放，支持 IMA 或 Microsoft ADPCM 的 WAV、24 位 PCM 的 Wave64（`.w64`）、16 位或 24 位大端 PCM 的 AIFF、ALAC 或大端 32 位浮点 PCM 的 CAF、A-law 或 μ-law 的 AU、AMR-NB（`.amr`）、AMR-WB（`.awb`）、Ogg Speex（`.spx`）、Ogg Opus（`.opus`）、WavPack（`.wv`）、APE（`.ape`）、TTA（`.tta`）、WMA Lossless（`.wma`）和 RealMedia（`.rm`）中的 Cook 音频。纯音频 MPEG‑TS 文件也支持 LATM 封装的 HE‑AAC。MPEG‑TS 的节目表必须将音轨声明为 AAC‑LATM。沿用 `open()`、`play()` 和 `seek()`。

播放未加密的本地 DVD ISO 时，用示例的 **Choose media** 选择文件。播放解包后的 DVD 时，用 **Choose BDMV or VIDEO_TS folder** 选择 `VIDEO_TS` 文件夹本身。将已授权访问的文件或目录路径传给 `open()`，使用默认后端或指定 `backend: "native"`。默认打开标题 1。从 `mediaInfo.dvd` 读取当前标题及标题总数，用 `{ dvdTitle: 2 }` 重新打开同一片源即可选择标题 2。播放器支持连续单角度标题。可通过 `mediaInfo.chapters` 跳转章节、`startTime` 在所选标题内续播，并通过字幕菜单或 `selectSubtitleTrack()` 选择位图字幕。切换标题后重新读取轨道和章节。目前尚未支持 DVD 菜单导航。

播放蓝光 ISO 时，将已授权访问的本地文件路径传给 `open()`。播放蓝光目录时，用 `DocumentPicker.pickDirectory()` 选择 `BDMV` 文件夹本身，并传入返回的路径。示例提供了 **Choose BDMV or VIDEO_TS folder** 按钮。两种片源都使用默认后端或指定 `backend: "native"`。

播放器默认打开时长最长的标题。`mediaInfo.bluRay` 会返回当前的 `playlist` 以及 `titles` 列表，每个标题包含 `playlist`、以秒为单位的 `duration` 和 `chapterCount`。选中其他标题后，以 `{ bluRayPlaylist: title.playlist }` 重新打开同一片源，再读取新标题的 `chapters` 和 `tracks`。有多个标题时，示例会显示切换按钮。内嵌 PGS 可选为主字幕或副字幕。当前暂未提供光盘菜单。

显式 native 当前不提供单层杜比视界 Profile5/8 重建；这类源请使用 auto、system 或 remux。普通原生 PQ/HLG 支持不等于杜比视界支持。

`mediaInfo.audioTranscoded` 表示是否经过兼容转换；`preservesCompressedAudio`、`outputAudioCodec`、`outputAudioChannels` 和 `outputAudioSampleRate` 分别描述实际输出，原始轨道信息仍保留。转换后的 AAC 为有损立体声，不保留 Atmos/DTS:X 对象。

原生音频默认输出立体声 PCM；原生路径可设置 `audioOutput: "multichannel"` 保留支持的布局，最多 8 声道，未知或不支持的布局会明确失败。系统/转封装请求会拒绝该选项。默认立体声和多声道模式解码标注 Atmos 或 DTS:X 的源时，不保留对象音频输出；显式对象模式见下文。显式原生播放支持 10-bit BT.2020 PQ/HLG，并向系统渲染器传递支持的 HDR10+ 逐帧元数据以适配显示器；普通 HDR 和单层杜比的自动选择继续使用系统/转封装策略。系统 HDR10/HLG/杜比效果取决于源、系统、显示器和音频路由。转封装路径接受系统可播放的单层杜比视界 Profile5/8。支持的 Profile7 MEL/FEL 使用原生重建，接受合并或独立的基础层/增强层轨道，包括增强层内携带初始化参数的形式；自动选择也使用该路径。显式 system/remux 会拒绝双层文件；层缺失或时间戳不匹配会明确失败。不提供 TrueHD Atmos 直通或Profile 转换。实际 HDR10+ 渲染取决于系统和输出路由，传递元数据不代表显示器认证。`getCapabilities()` 描述实现边界，不能认证当前连接的显示器或功放。

重建 Profile7 时，`mediaInfo.dolbyVisionReconstructed` 表示已完成两层合成，`dolbyVisionLayers` 为 `combined`/`separate`，`dolbyVisionEnhancement` 为 `mel`/`fel`。输出为 `hdrOutput: "linearBT2020"`，保留浮点 HDR 画面，不保留原始杜比码流。`getCapabilities().native.dualLayerDolbyAvailable` 表示组件可用性。输入支持10-bit HEVC层、12-bit VDR和常规单分区映射；不支持的配置会拒绝，不会只显示基础层。设备无法硬解的HEVC变体可选择 `decoder: "software"`。

`MediaProbe.inspect(source)` 可在不开始播放的情况下读取轨道、编码、分辨率、帧率、码率、已知色深、章节和元数据。杜比配置和空间音频标签描述源，不代表已验证的输出。系统播放也会提供可读取的轨道格式、常用元数据与章节；系统未暴露的值保持缺失，不会把某条音轨的声道信息猜配给其他备选音轨。探测得到的 ID 仅属于该次探测；选择播放轨道时，应使用该控制器 `getTracks()` 返回的 ID。打开新媒体后旧 ID 失效。

## 画面调整

播放受支持的本地 SDR 视频时，可调用 `await player.setVideoAdjustments({ saturation: 0.6, brightness: 0.12, contrast: 1.15 })`。饱和度范围为 0 到 2，默认 1。亮度范围为 −1 到 1，默认 0。对比度范围为 0 到 4，默认 1。省略的参数使用默认值，传入 `{}` 可恢复原画。暂停时也会更新画面，并保留播放位置。

系统后端支持本地 SDR 文件。原生后端支持最高 1920 × 1088 的 8 位逐行 H.264。软解支持 BT.709 或未声明的色彩，硬解需要输出带明确 BT.709 色彩信息的 8 位画面。转封装后端支持最高 1920 × 1088 的本地单视频轨 8 位 H.264，色彩为 BT.709 或未声明。转封装的画面调整应用于 App 内和由 App 呈现的外屏，调整后的画面最高以 60 fps 更新。系统画中画和 AirPlay 显示原色。在示例中用 **Open local video for clip export**、**Open local SDR video for native adjustments**、**Open local BT.709 video with hardware decoding** 或 **Open local video with remux** 打开受支持的视频，再点 **Try SDR picture adjustments** 或 **Restore original picture**。如已开启 A–B 循环，请先退出循环再修改参数。读取当前帧得到调整后的画面，独立抽帧和片段导出使用原片。

在支持 MetalFX 的设备上，用 `{ backend: "native", upscaling: "metalFX" }` 打开本地 8-bit BT.709 H.264 视频可启用空间超分。输入须为方形像素，最高 1920 × 1080、30 fps。最多放大两倍，输出上限为 2560 × 1440。超分像素缓冲仍被系统占用时，播放器可直接显示原分辨率帧。省略 `upscaling` 使用默认缩放。

## 轨道与字幕

`getTracks()` 会为识别到的隐藏式字幕轨返回 `closedCaption: true`。和其他字幕轨一样，可用 `selectSubtitleTrack(id)` 选择。原生播放支持 MOV 文件中的独立 CEA-608 字幕轨。

原生播放在解码带有 A53 字幕数据的视频时，会发现内嵌的 CEA-608 字场和 CEA-708 数字服务。收到 `tracks` 事件后可刷新列表。可将任一可用字场或服务选为主字幕或副字幕。CEA-708 沿用视频的文字字幕外观和布局。跳转后，播放器收到能重建字幕文字的更新时才会显示。

使用 `selectAudioTrack(id)` 和 `selectSubtitleTrack(id | null)`。原生/转封装字幕使用独立且有资源限制的读取器；回退跳转可能需要重新扫描稀疏字幕源，并可能触发资源或时间限制。系统轨道切换遵循媒体提供的可选轨道组。

在 `selectSubtitleTrack`、`loadSubtitles`、`loadSubtitleFile`、`setSubtitleStyle` 或 `clearSubtitles` 的最后一个参数传 `"secondary"` 即可操作副字幕。例如 `await player.loadSubtitleFile(path, undefined, "secondary")` 可以把另一种语言显示在主字幕上方。`secondarySubtitleDelay` 和 `secondarySubtitlesEnabled` 独立控制副字幕的时间和开关。原生与转封装支持选择第二条内封字幕。系统后端的副字幕支持外部文件或文本。内置播放器的字幕菜单可分别选择或关闭两路字幕。

在 iOS/iPadOS 26+ 和 macOS 26+ 上，`await player.translatePrimarySubtitles({ source: "en", target: "zh-Hans" })` 可使用已安装的语言模型翻译主字幕。先打开视频，再加载 SRT、WebVTT、ASS/SSA 或定时文本字幕。用原生或转封装播放本地视频时，也可选择内嵌的 SubRip、WebVTT、MP4 定时文本（tx3g）或 MKV ASS/SSA作为主字幕。方法返回翻译的条数。翻译完成后，播放器会替换副字幕，并保留每条字幕原来的时间范围。翻译期间可继续播放和拖动。更换或清除主字幕会清除对应译文。单独选择的副字幕会继续显示。**Try offline English to Chinese subtitles** 会加载两条样例字幕。体验内嵌字幕时，用原生或转封装按钮打开本地视频，在播放器的字幕菜单选中已内嵌的英文字幕，然后点 **Translate selected English subtitles**。两个示例都需要设备已安装英语和简体中文模型。

通过原生或转封装播放远程文件时，可以选择 MP4 内嵌的 WebVTT 或定时文本（tx3g）主轨，也可以选择 MKV 内嵌的 SubRip、ASS 或 SSA 主轨。原生播放也支持 WebM 内嵌的 WebVTT 主轨。ASS/SSA 主轨保留原有特效，副轨以纯文本显示翻译后的对白。HTTP(S) 片源需要支持字节范围请求。MP4 需要完整的字幕样本索引，MKV 和 WebM 所选字幕轨的 Cues 需要包含时长和簇位置。有相对块位置时直接读取字幕块，省略时在索引所指、最大 8 MiB 的簇内精确匹配字幕。译文随播放更新，显示为副字幕。方法返回首个窗口翻译的条数，遇到空档可以为 0。拖动会清除旧译文并从新位置更新。暂停时调整副字幕延迟也会更新译文。延迟变化使首个窗口过时时，首次翻译请求会取消。切换主轨、选择其他副字幕、清空任一字幕槽或换片会停止滚动翻译。

在 iOS/iPadOS 27+ 和 macOS 27+ 上，调用 `await player.setSpeechSubtitles({ language: "en-US", downloadIfNeeded: true })` 可以根据本地媒体的所选音轨生成字幕。媒体须使用 `backend: "native"` 和立体声输出。在 `open()` 前开启可从所选章节或续播点开始识别。已打开媒体时，从播放器随后准备的音频开始。只有 `downloadIfNeeded` 为 `true` 才会请求系统下载语言模型。识别在设备上处理文件音频，跟随拖动和音轨切换，A–B 循环期间暂停，文字显示在副字幕位置。传 `null`、改选其他副字幕或停止播放即可关闭。

传入 `targetLanguage` 可在设备上实时翻译语音，例如 `await player.setSpeechSubtitles({ language: "en-US", targetLanguage: "zh-Hans" })`。脚本可指定设备支持的语言对，翻译语言需事先安装。`downloadIfNeeded` 用于下载语音识别模型。译文生成后按原语音时间显示在副字幕位置，拖动或切换音轨时清除上一段译文。

在示例中点 **Play local video with English speech subtitles** 并选择本地英文视频。试着拖动或切换到另一条有对白的音轨，再在播放中点 **Turn off speech subtitles**。

在字幕菜单中选择「使用系统字幕外观」，或设置 `player.useSystemCaptionAppearance = true`。主副文字字幕使用设备的字幕颜色、字体、字号和背景。当系统允许字幕内容覆盖某个值时，字幕或脚本中明确指定的样式仍然生效。位图字幕和 ASS 的原有画面保持原样。关闭后使用播放器自己的字幕样式。

MKV 内封的 ASS/SSA 字幕会自动使用同一文件内附带的 TrueType 或 OpenType 字体。

打开媒体后，调用 `loadWordSubtitles(cues, slot?)` 可以按时间为字幕加上下划线。每条字幕包含一个 `words` 数组，元素为 `{ text, startTime, endTime }`。时间使用媒体秒数，字幕和词都须按时间顺序排列，各自的区间不能重叠。在 `text` 中保留所需的空格和标点。词间停顿时整句仍会显示。所选字幕槽的延迟、样式及开关继续生效。可运行示例会在当前位置添加一条逐词字幕。

一份逐词字幕最多 10,000 条，每条最多 128 个词，总计最多 50,000 个词。字幕文本总量最多 2 MiB，每条最多 4 KiB。使用 `clearSubtitles(slot?)` 清除。

```ts
await player.loadSubtitles(srtText, "srt") // srt、vtt、ass、ssa
player.subtitleDelay = 0.4 // 正值使字幕稍后显示
player.setSubtitleStyle({ fontSize: 28, color: "#FFFF00", position: "bottom" })
player.subtitlesEnabled = true
await player.loadSubtitleFile("/path/captions.sup")
await player.loadSubtitleFile("/path/captions.idx") // 同目录保留配套 .sub
player.clearSubtitles()
```

SRT 显示纯文本并移除基本标记。文本与本地文件 WebVTT 支持 STYLE 的 `::cue`、`::cue(.class)`，可设置 color/background-color、本地 font-family、px/em/百分比 font-size、normal/bold font-weight、normal/italic font-style 和 none/underline text-decoration；支持 cue 的 line/position/size/align/vertical 和 REGION 的宽度、行数及锚点，滚动区域无动画更新。支持 b/i/u/c/v/lang 内联标记，其他 CSS、选择器或标记会明确拒绝。Matroska 和 MP4（`wvtt`，含 fragmented MP4）内嵌 WebVTT 也保留源文件中的这些定位、内联样式和头样式。MP4 支持单样本多条字幕及用于清空字幕的空样本。不支持的内嵌包布局或样式会报错；暂不支持 MP4 字幕时间扩展（`ctim`）。ASS/SSA 默认保留原样式；显式字体/颜色/位置设置覆盖普通对白，带明确定位的标牌保留源布局，`assFontScale` 范围为 0.5–3。位图字幕保持原始像素。外挂文本字幕请使用 UTF-8。本地字幕文件支持 SRT/VTT/ASS/SSA、PGS `.sup` 和 VobSub `.idx`/`.sub`，VobSub 两个文件需要一起导入。加载外挂字幕会关闭已选中的内嵌字幕；打开或停止媒体会清空叠加内容。

文本字幕最多 8 MiB、50000 条；ASS 最多 2 MiB、10000 个事件，同时显示最多 32 个事件。文本查找最多显示 128 条活动字幕。渲染另有像素、缓存和合成工作量限制，流式读取还有时间限制。图形字幕不会自动生成可朗读文本；请在完成的 UI 中做真实 VoiceOver 验证。

用原生或转封装播放本地 MP4 时，可从 `getTracks()` 取得内嵌定时文本（`tx3g`）轨道，再用 `selectSubtitleTrack()` 选中。

## 弹幕

```ts
await player.loadDanmaku([{ id: "one", time: 2, text: "你好", mode: "scroll", color: "#FFFFFF", fontSize: 24 }])
await player.injectDanmaku([{ time: player.position + 1, text: "新弹幕", mode: "top" }])
player.setDanmakuStyle({ speed: 1, area: 0.5, blockedWords: ["剧透"], blockedAuthors: ["blocked-id"] })
player.danmakuOpacity = 0.8
player.danmakuEnabled = false
```

模式为 `scroll`（从右向左）、`reverse`（从左向右）、`top`、`bottom` 和 `animated`。时间、暂停、跳转和倍速都跟随媒体。速度范围为 0.4–2，显示区域为 0.1–1，透明度为 0–1。最多加载 50000 条、8 MiB，每次最多注入 1024 条，每条最多 512 字符。拥挤轨道或过长文本可能被省略，以限制渲染开销。过滤使用不区分大小写的普通子串匹配和作者 ID，可使用下述关键帧结构编排动画，不支持第三方脚本动画。系统开启“减弱动态效果”时隐藏滚动和动画弹幕。`getActiveDanmaku()` 提供最多 64 条当前未屏蔽的文字，可用于无障碍替代界面；移动弹幕不会持续自动朗读。

导入本地 UTF-8 文件或文本：

```ts
const report = await player.loadDanmakuFile("/comments.xml")
await player.loadDanmakuText(JSON.stringify([{ time: 1, text: "你好", mode: "reverse" }]), "json")
console.log(report.format, report.loaded, report.skipped, report.unsupportedModes)
```

JSON 使用与 `loadDanmaku` 相同的弹幕数组。XML 接受 Bilibili 兼容的 `i/d` 文档和弹弹play 的 `ArrayOfVisualDmItem` 文档。Bilibili 模式 1/4/5/6 对应滚动/底部/顶部/反向。高级、脚本及其他未知 XML 模式会被跳过并在结果中报告，内容不会执行。文件必须是最多 8 MiB 的普通 UTF-8 `.json` 或 `.xml` 文件；其他扩展名可显式传入可选的 `format`。文档畸形时拒绝导入，保留现有弹幕。后发的加载、注入、清空或媒体源切换会使先前导入失效。


使用 `animated` 和归一化的文字中心坐标编排动画：

```ts
await player.injectDanmaku([{ time: 3, text: "你好", mode: "animated", animation: [
  { at: 0, x: 0.2, y: 0.3, opacity: 0 },
  { at: 2, x: 0.8, y: 0.6, opacity: 1, rotation: 90, scale: 1.5 },
] }])
```

每条使用 2–32 个 `at` 严格递增的关键帧，从相对弹幕开始时间的 0 秒开始，最后一帧为 0.1–20 秒。`x`/`y` 范围 0–1，透明度 0–1，旋转 -3600–3600 度，缩放 0.25–4。外观默认透明度 1、旋转 0、缩放 1。属性随媒体时间线性插值，普通弹幕速度不会拉伸动画时长。动画使用作者指定的位置，可能与其他弹幕重叠。整份文档在 8 MiB 预算内最多含 100000 个关键帧。仅 `animated` 模式可提供 `animation`；动画结构不合法时整次操作拒绝，保留现有弹幕。JSON 导入接受相同结构，Bilibili 模式 7 和脚本模式仍会跳过并报告。


## 后台音频

```ts
await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
await SharedAudioSession.setActive(true)
player.backgroundAudioEnabled = true
player.on("backgroundAudio", value => console.log(value.videoSuspended))
player.on("backgroundAudioError", value => console.log(value.message))
```

偏好默认为 `false`，共享音频会话仍由脚本配置。原生媒体有选定音轨时，开启后会在 App 失去活动状态时切换为仅解码音频，返回前台后按当前媒体时间恢复视频。暂停、倍速和源时间跳转保持原有含义。`mediaInfo.videoSuspended` 及原生播放状态快照反映当前模式，不代表当前一定有可听声音；视频暂停输出期间，截图或当前帧读取可能不可用。

激活的画中画优先保留视频；开启此偏好时，关闭浮窗可接续后台音频。后台打开另一个原生源需要先开启此偏好且媒体包含音轨；准备过程恰遇退后台而被中断时，操作可能拒绝，可重试。系统/转封装播放请求系统尽力继续，关闭偏好后恢复系统自动策略，仍受设备、音频会话和系统限制。后台关闭偏好且没有活动画中画窗口时会暂停播放。可选控制栏的设置菜单也提供此偏好。后台偏好本身不改变音频输出模式；默认立体声和多声道模式不保留 Atmos/DTS:X 对象信息，显式对象模式见下文。

## 画中画

先打开视频并保持其 `VideoPlaybackView` 挂载。通过 `player.getPictureInPictureState()` 读取实际的 `supported`、`possible`、`active` 状态。平台支持时，可选控制栏的设置菜单也提供画中画入口。

```ts
const off = player.on("pictureInPicture", state => console.log(state.active))
if (player.getPictureInPictureState().possible) await player.startPictureInPicture()
player.stopPictureInPicture()
off()
```

启动操作在系统窗口激活后完成；不可用、取消、超时或媒体源被替换时拒绝，不会自动启动。原生、系统和转封装视频复用各自的播放输出。原生播放可在画中画激活时退后台继续，没有激活窗口时退后台会暂停；不需要浮窗时，可使用下面的后台音频偏好。收到 `pictureInPictureRestoreRequested` 时可导航回包含视频视图的页面，恢复成功取决于该视图是否已挂载。`pictureInPictureError` 提供错误消息。替换媒体、停止或销毁控制器会关闭浮窗。可用性取决于设备和当前播放状态。

使用 `remux` 后端时，浮窗用系统字幕外观和片源时间显示一条内嵌文字轨。支持 SubRip、WebVTT、MP4 定时文本和 ASS/SSA 的纯文本。两条已启用的字幕都支持时优先显示主字幕。主字幕关闭、清除或无法交给系统时，显示已启用且受支持的副轨。自定义样式和延迟、外部字幕、图形字幕、弹幕及 App 控件保留在播放页面。

使用 `native` 播放受支持的本地 SDR 或 HDR10 文件时，可将 SRT、WebVTT、ASS 或 SSA 加载到主字幕位置，让字幕在画中画中显示。ASS 和 SSA 保留作者样式和动画。通过 `setSubtitleStyle()` 明确设置的样式也会应用到浮窗的 ASS/SSA 对白。使用 `selectSubtitleTrack()` 选择本地 MKV 中有可用字幕索引的 ASS/SSA 或 PGS 主轨。内嵌 ASS/SSA 会使用文件中受支持的字体附件。PGS 保留原始位置，也可用 `loadSubtitleFile` 加载本地 `.sup`。切换或关闭字幕会在当前位置刷新画面，暂停时也适用。原生画中画期间的快照可能包含正在显示的字幕，独立抽帧仍返回源视频画面。

## 图像与原始帧

`await snapshot()` 返回不含字幕、弹幕和控件的视频图像；系统和转封装后端按当前媒体时间生成图像。暂不可用或受保护的图像会拒绝。`await extractFrame(seconds)` 独立解码覆盖或紧随指定时间的第一帧，返回帧包含实际显示时间。原生 PQ/HLG 帧提取保留支持的10-bit像素和色彩信息，支持的Profile7提取返回重建后的HDR画面；其他不支持的杜比配置或受保护图像仍可能拒绝。

`copyCurrentFrame()` 返回原生/系统/转封装后端的当前帧，尚无可用画面时为 `null`。原生显示帧读取要求 iOS/iPadOS 17.4+ 且处于暂停状态，请先调用 `pause()`；无法从渲染器获得准确时间时，其时间为 `null`，转封装时间对应原片。`VideoFrame` 包含尺寸、像素格式、平面数量、`copyPlane(index)` 和 `toImage()`；使用 `toImage({ dynamicRange: "hdr" })` 可将高光保留在半浮点扩展线性 BT.2020 图像中，普通调用保持原有图像转换。后续图像编码决定是否继续保留该范围。平面副本支持 BGRA/ARGB/RGBA/ABGR、RGBA-half、NV12 和 P010，保留行跨度并将填充字节置零。软件输出会根据尺寸和精度选择布局：4K 级 8 位 SDR 可使用 NV12，支持的 10 位 SDR 使用 P010 保留精度；较小的 8 位画面保留原有 BGRA 路径。读取平面数据前先检查 `pixelFormat`、`planeCount` 和 `bytesPerRow`；其他原生格式可能拒绝平面复制。请及时调用 `frame.dispose()`：每个控制器最多保留两个活动帧，共享 64 MiB 帧预算，且同一时间只允许一个图像/截帧操作。释放控制器会使它的帧失效。

`pixelFormat` 使用 FourCC：`420v`/`420f` 分别表示有限/完整范围 NV12，`x420`/`xf20` 分别表示有限/完整范围 P010。两者均先提供 Y 平面，再提供交织的 CbCr 平面。P010 每个采样值以小端无符号 16 位存储，有效 10 位位于高位，右移 6 位即可读取采样值。

## 播放器与自定义视图

`VideoPlaybackView` 本身没有控制栏；每个控制器只挂载一个播放表面。`videoGravity` 可选 `resizeAspect`、`resizeAspectFill` 或 `resize`；`rotation`、`mirrored` 和 `zoom`（1–8）控制视频。字幕和弹幕在视口中保持正向。

通过 `gestures: true` 启用手势：单击播放/暂停；双击按画面左右半区后退/前进 10 秒；横向拖动跳转；右侧竖向拖动调节播放器音量，左侧调节临时屏幕亮度；长按临时使用 2 倍速；双指缩放。表面移除时，如果亮度/倍速未被其他操作改变，会恢复临时设置。屏幕亮度行为取决于设备。播放、暂停和跳转也提供无障碍操作；请同时提供可见控件，并在目标设备验证触摸、焦点和 VoiceOver。

`VideoPlaybackPlayer` 将画面与悬浮控制层整合，提供播放/暂停、前后跳转、连续进度条、时间、倍速、字幕、音轨、章节、弹幕、音量、后台音频及可用的画中画入口。单击画面显示或隐藏控件，播放中默认三秒后隐藏；暂停、加载、缓冲或开启 VoiceOver 时保持显示。在 Mac 上，全屏按钮会将视频和控制层一起移到独立的全屏窗口。按 Esc 或点击退出全屏按钮可回到原播放位置，无需重新打开媒体。画中画活动期间不可切换全屏。拖动时会显示目标时间，有画面时也会显示缩略图。松手才跳转。本地视频可预览远离当前进度的画面。远程视频可使用附近已有的画面。使用原生或转封装后端并启用 `resumeCache` 的远程 MP4、MKV 也可从当前片源版本的磁盘缓存预览，所需数据缺失时只显示目标时间。生成缩略图不会发起额外网络请求。

在「更多选项」中选择「在小窗播放」，即可在 App 内保留同一视频和当前位置。小窗可以播放、暂停、恢复或关闭。脚本仍在运行时，离开播放页可以保留小窗。关闭小窗会暂停播放，停止播放器或退出脚本会关闭小窗。

要把画面显示到外屏并在本机保留控制，把同一个控制器传给本机的 `VideoPlaybackPlayer`，以及 `ExternalDisplayContent` 内的 `VideoPlaybackView`。外屏呈现时会接管画面，停用或断开后从当前位置把画面交还本机。正在使用的系统画中画、App 内小窗或 RealityView 继续保有视频输出。

接受 `controller`、`title`、可选 `queue`、`language: "en" | "zh"`、`onError`、`autoHideDelay`（秒，`0` 关闭自动隐藏）、`showFullscreenButton` 和 `onFullscreenChange`。`topTrailing`、`bottomTrailing` 可插入自己的视图，也支持画面变换参数和通用视图修饰。`gestures: false` 关闭跳转、音量、亮度、长按和缩放手势，仍可单击显示控制层。在滚动页面中建议设置高度。组件不负责打开/释放控制器或配置音频会话。

```tsx
<VideoPlaybackPlayer
  controller={player}
  title="我的影片"
  autoHideDelay={3}
  frame={{ height: 260 }}
  onError={error => console.log(String(error))}
/>
```

需要完全自定义界面时，显示 `VideoPlaybackView`，通过自己的按钮调用控制器，并订阅 `state`/`progress`；组件卸载时取消订阅。不要对同一控制器同时挂载纯视图和 `VideoPlaybackPlayer`。

## 播放列表与历史

`VideoPlaybackQueue`、`VideoPlaybackQueueItem` 和 `VideoPlaybackHistoryEntry` 可直接全局使用。

```ts
const queue = new VideoPlaybackQueue(player, [
  { id: "episode-1", source: "/path/1.mkv" },
  { id: "episode-2", source: "/path/2.mkv" },
])
queue.importHistory(savedHistory)
await queue.select(0) // 续播有效进度，然后播放
await queue.next()
queue.repeat = "all" // none、all、one
const history = queue.exportHistory() // 用自行选择的存储方式持久化
queue.dispose() // 移除列表监听，player 仍由调用方拥有
await player.dispose()
```

播放列表和历史最多 1000 项，ID 必须唯一。`autoAdvance` 默认为 true。`select(index, { autoplay?, resume? })`、`previous()`、`next()` 和 `replace(items)` 都是异步方法；后续选择/替换会取代之前的操作。自动切集错误通过 `queue.onError` 传递，请提供处理函数。仅在当前时长已知且记录进度未到结尾时尝试续播。历史在脚本保存之前仅保留在内存中，视图和控制器不会自行写入媒体库或历史数据库。


## 持久文件缓存与离线播放

`await VideoPlaybackCache.open({ identifier?, maximumBytes?, maximumEntryBytes? })` 打开当前已保存脚本的私有缓存；临时代码须先保存为脚本。identifier 默认为 `"default"`；总容量默认为 1 GiB，单文件上限默认为 512 MiB 与总容量中的较小值。总容量支持 1 MiB–32 GiB；重新打开同一 identifier 时须使用相同上限。

`prepare(url, { headers? })` 完整下载 HTTP(S) 媒体单文件，已有就绪条目时直接复用；`resolve(url, { headers? })` 仅查找已就绪文件，未命中返回 `null`。URL 和请求头共同标识条目，凭据不同的请求不会混用文件。就绪条目一直保留到删除、清理或容量淘汰，已有文件可直接离线使用。服务器有更新时可移除旧副本再下载。下载中断会清理未完成的文件。`prepare`/`resolve` 不接收流清单；HLS 点播可使用下文的 `prepareHLS`/`resolveHLS`。DASH 点播可使用下文的 `prepareDASH`/`resolveDASH`；受保护流许可证的离线下载仍不支持。

```ts
const cache = await VideoPlaybackCache.open({ identifier: "movies" })
const url = "https://example.com/movie.mp4"
const source = await cache.resolve(url) ?? await cache.prepare(url)
await player.open(source, { backend: "auto" })
await source.dispose()
await player.play()
```

播放器打开后会独立保留文件直到停止、销毁或切换来源，因此释放 source 不会中断播放。打开缓存媒体沿用本地文件访问权限；缓存源仅供所属脚本使用，传入 player.open 时不能覆盖请求头。

`getStatus()` 返回已完成/准备中字节数、预留容量、条目数量和上限；`getEntries()` 返回条目 key、大小及 Unix 时间戳。`remove(key)` 对仍被使用的条目返回 `false`；`clear()` 只删除未被保留的完整文件并返回数量。清理前释放不再使用的缓存源对象，活动播放器仍会保护自己的文件。`cancel()` 停止该管理对象的待处理操作；`await dispose()` 还会释放它创建的源对象，保留完整文件和已打开的播放器。

## 下一项预加载

当前视频正在播放或暂停时，可以调用 `await queue.preloadNext()`。未配置缓存时，队列可提前准备下一项，以便更快切换。支持系统后端能够直放的文件和点播 HLS，也支持从头播放、使用 `backend: "native"`、自动解码和立体声的兼容本地 MP4 或 MKV。队列只保留一项准备结果，当前视频维持原来的播放或暂停状态。遇到不支持的选项时返回 `false`，准备失败时返回错误。仍可通过正常选片流程打开该条目。使用完队列后调用 `dispose()` 释放准备结果。

设置 `queue.cache = cache` 后，`preloadNext()` 会下载符合条件的文件。选片时优先使用就绪的缓存文件，没有缓存则打开原始来源。仅设置缓存只会启用查找。播放列表和导出的历史保留原始来源。

```ts
queue.cache = cache
await queue.preloadNext()
await queue.next()
// 页面关闭时清理：
queue.dispose()
await player.dispose()
await cache.dispose()
```

## 调整 HDR 输出

打开原生视频后，可使用 `await player.setToneMapping({ mode: "reinhard", exposureEV: 0, whitePoint: 16 })`，将支持的 PQ、HLG 或重建后的 Profile7 HDR 画面映射到 SDR。`exposureEV` 范围为 -8 到 8；`whitePoint` 范围为 0.25 到 256，以 203 尼特参考白为相对单位，默认分别为 0 和 16。这是全局映射，SDR 画面保持原样。使用 `await player.setToneMapping({ mode: "system" })` 恢复原始输出，不附加其他参数。系统／转封装播放会拒绝此操作。

设置在跳转、暂停后保留，打开其他源时重置。通过 `mediaInfo.toneMappingMode`、`toneMappingApplied`、`toneMappingExposureEV`、`toneMappingWhitePoint` 查看设置及实际应用状态；`hdrOutput` 表示实际输出，轨道色彩信息仍描述原片。截图和当前帧反映映射后的播放画面，独立的 `extractFrame()` 保留原片 HDR。`getCapabilities().nativeToneMapping` 返回可用模式。可选控制菜单为支持的原生 HDR 源提供原始 HDR／SDR 映射选择。这不代表显示器色彩准确性已获认证。

## TrueHD 对象音频输出

文件播放时，可用 `await player.open(source, { backend: "auto", audioOutput: "spatial" })` 让播放器自动选路并优先尝试对象音频。支持的双层杜比视界会走原生重建。对象音频不兼容时，播放器可以回退立体声，或选用兼容的系统／转封装路径。这个组合使用自动解码。用 `mediaInfo.backend` 和 `mediaInfo.outputSpatialLayout` 查看实际结果。

对于 Matroska/MKV 源中支持的 48 kHz TrueHD Atmos 对象音轨，使用 `await player.open(source, { backend: "native", audioOutput: "spatial" })`。该模式将对象渲染为 12 声道的 7.1.4 PCM，改变播放输出，不修改原文件，也不直通原始 TrueHD 压缩码流。默认立体声和已有多声道模式保持原样；DTS:X 标准高度输出见下文，动态 DTS:X 对象和 IMAX 呈现不包含在内。

首条音轨为普通 AC-3 或 AAC 时，空间模式可选中后面的 TrueHD Atmos 或支持的 DTS:X 音轨。打开后可通过 `mediaInfo.tracks` 查看实际选中的音轨。

`mediaInfo.objectAudioDecoded` 表示已生成对象渲染后的 PCM；`outputSpatialLayout` 为 `"7.1.4"`，`outputAudioChannels`／`outputAudioSampleRate` 报告实际输出，轨道信息仍描述原片。`getCapabilities().nativeObjectAudioFormats` 和 `nativeSpatialOutputLayouts` 报告实现能力。实际空间播放取决于连接的输出设备；无法确定路由结果时，`spatialAudio` 保持 `null`。请按播放用途配置 `SharedAudioSession`。

跳转、暂停、切换音轨和后台音频设置会保留该模式；切轨应选择另一条支持的对象音轨，不兼容音轨会被拒绝。无对象、数据损坏、不支持的对象控制或容器裁切信息会明确报错。具体设备／输出路由的可用性仍可能不同，输出元数据本身不代表耳机或 Atmos 接收设备已获验收。

## DTS:X 标准高度输出

对支持的 48 kHz DTS:X 标准呈现，使用 `await player.open(source, { backend: "native", audioOutput: "spatial" })`。输出为 12 声道 7.1.4 PCM，包含源中的高度声道及其支持的扬声器位置；不直通 DTS 压缩码流，也不渲染动态对象或 IMAX 呈现。默认立体声和多声道行为保持原样。

实际解码的高度进入 PCM 输出后，`mediaInfo.heightAudioDecoded` 才变为 `true`。此声道呈现的 `objectAudioDecoded` 保持 `false`，`outputSpatialLayout` 为 `"7.1.4"`；无法确定路由结果时，`spatialAudio` 为 `null`。实现可用时，`getCapabilities().nativeHeightAudioFormats` 包含 `"dtsXStandard"`。这些值不代表外接功放或耳机已经验收。

打开或跳转后，解码器保留正常的前 512 样本滤波预热，保留初始 PCM 和时间；预热期间的高度不计为实际高度输出。源在没有产生真实高度时结束，会明确拒绝。扩展缺失或损坏、不支持的布局、IMAX 和不连续时间戳会报错，不会静默切成仅床通道输出。暂停、跳转、切换支持的音轨、画中画和后台音频偏好会保留所选输出模式。

## HLS 点播离线文件

`prepareHLS(url, { headers?, maximumBitRate? })` 将完整、未加密且自包含的 HLS 点播保存为本地媒体文件。支持 MPEG-TS 分片，或使用一个初始化段的 fragmented MP4；清单必须有限且包含 `ENDLIST`。主清单会选择不超过 `maximumBitRate`（比特/秒）的最高可支持自包含变体；省略则选最高档。该选项要求输入主清单，用于选择变体，不是下载限速。

```ts
const cache = await VideoPlaybackCache.open({ identifier: "offline" })
const options = { maximumBitRate: 4_000_000 }
const preparing = cache.prepareHLS("https://example.com/master.m3u8", options)
// 准备期间，可按界面需要轮询 cache.getStatus()。
const source = await preparing
await player.open(source)
await source.dispose() // 播放器保留自己的文件租约
// 重启后（包括断网时）查询：
const saved = await cache.resolveHLS("https://example.com/master.m3u8", options)
if (saved) { await player.open(saved); await saved.dispose() }
```

`resolveHLS` 不发起下载，URL、请求头和码率选项需与准备时一致。`getStatus()` 提供 `hlsPreparing`、`downloadedSegments`、`totalSegments` 及原有 `pendingBytes`。解析清单时段数为零，准备结束后归零；进度汇总当前准备任务，完成以 `prepareHLS` 的 Promise 成功为准。

取消、释放、容量限制、使用中文件保护和清理沿用原缓存 API。整个准备过程最长30分钟；仅就绪文件可离线打开，不暴露半文件。调用方请求头仅发往同源资源，跨源重定向时移除；索引不保存原URL或请求头。

首包支持一层主清单、最多256变体、10000媒体段、每清单1MiB、解析后资源地址总长8MiB及声明总时长24小时。分离音视频/字幕rendition、加密/DRM、直播、byterange、不连续时间轴、变更初始化段及未知清单扩展会明确拒绝。内容不转码，保存文件必须通过实际媒体容器探测。播放列表自动预加载仍只处理完整HTTP媒体文件。`getCapabilities().persistentHLSCache` 报告实现可用性，不保证后台下载连续运行。


## 静态 DASH 离线缓存

`prepareDASH(url, { headers?, maximumBitRate? })` 将完整、未加密且只有一个 Period 的静态 DASH 点播保存为本地 MP4。视频选择不超过 `maximumBitRate`（比特/秒）的最高可支持表示；声明了音轨时同时选择最高可支持音频表示。省略码率限制则选最高可支持视频档位。保留音频，内容不转码。

```ts
const cache = await VideoPlaybackCache.open({
  identifier: "offline-dash",
  maximumBytes: 1024 * 1024 * 1024,
  maximumEntryBytes: 512 * 1024 * 1024,
})
const options = { maximumBitRate: 4_000_000 }
const saved = await cache.prepareDASH("https://example.com/media.mpd", options)
await player.open(saved, { backend: "native" })
await saved.dispose() // 播放器持有独立租约，直到停止或释放
// 之后可离线查找：
const hit = await cache.resolveDASH("https://example.com/media.mpd", options)
if (hit) { await player.open(hit); await hit.dispose() }
```

`resolveDASH` 不下载，URL、请求头和码率选项需与准备时相同。`getStatus().dashPreparing` 为正在准备的 DASH 数；`downloadedSegments`/`totalSegments` 汇总 HLS 与 DASH 媒体段，不含初始化文件。`pendingBytes` 包含暂存输入及输出。段数完成时 MP4 仍可能在准备，应以准备 Promise 成功为准。

准备阶段为下载轨道和最终文件临时预留 **2 倍 `maximumEntryBytes`**。输入轨道总大小与最终 MP4 各自不得超过单条上限，容量不足会拒绝请求。完成后沿用原有缓存容量、淘汰、重启命中及活动租约保护。取消/失败不发布可播放的半成品。本 API 不提供中断续传，也不保证 App 挂起时继续下载。

首包支持独立 fMP4 轨道中的 H.264/HEVC 视频及可选 AAC/AC3/EAC3 音频，一个视频和最多一个音频 AdaptationSet，Period 从零开始且不超过24小时；支持 SegmentTemplate 的 Number/Time、固定 duration 或有限且从零连续的 SegmentTimeline 重复、BaseURL 和模板继承。清单最多1MiB、256表示、总计10000媒体段及解析后资源地址8MiB。直播、加密/DRM、多Period、多个同类型AdaptationSet、字幕、多路复用轨道、SegmentList/SegmentBase、负重复、presentation offset及未知扩展会明确拒绝。`getCapabilities().persistentDASHCache` 报告实现可用性。队列自动预加载仍仅接受完整 HTTP 媒体文件。


## danmu_api 弹幕服务

可配置自己的 [danmu_api](https://github.com/huangxd-/danmu_api) 兼容服务。`baseURL` 是部署根地址，包含需要保留的部署路径或 token 前缀；客户端追加 `/api/v2/…`。可选请求头仅用于该服务，跨域或变更协议的重定向会拒绝。不内置公共服务地址。

```ts
const service = { baseURL: "https://example.com/your-prefix" }
const matches = await DanmuAPI.match(service, "示例.S01E01.mkv")
if (matches.length) {
  const details = await DanmuAPI.getBangumi(service, matches[0].animeId)
  // 先打开对应影片，再加载弹幕：
  await player.open("/path/to/movie.mkv")
  const report = await player.loadDanmakuFromAPI(service, { episodeId: matches[0].episodeId })
}
```

`DanmuAPI.search(service, keyword)` 搜索作品；`match(service, fileName)` 按文件名匹配；`searchEpisodes(service, { anime, episode? })` 搜索剧集；`getBangumi(service, animeId)` 返回作品详情和可用剧集。返回的 ID 统一为字符串，ID 输入也接受正的安全整数。没有搜索/匹配结果时返回空数组，服务或 HTTP 失败以稳定错误码拒绝。

`player.loadDanmakuFromAPI(service, { episodeId }, { segmented? })` 也可用 `{ url: videoPageURL }` 代替剧集 ID。默认获取完整一集；`segmented: true` 将服务返回的分片描述发送回同一服务，顺序获取有界分片，全部完成后再显示。`DanmuAPI.getComments` 参数相同，返回转换后的 `comments` 数组及报告，便于手动过滤或调用 `player.loadDanmaku(batch.comments)`。

报告包括 `loaded`、`skipped`、`unsupportedModes`、`segments` 和 `videoDuration`（服务返回的正时长，否则 `null`）。时长仅供参考，不修改播放器的媒体时长。支持服务常用四字段属性及标准八/九字段属性，转换为滚动、反向、顶部、底部弹幕；可执行/高级脚本等不支持模式跳过并计数，不执行脚本。重叠分片中的相同弹幕会去重，不渲染额外渐变、点赞或来源专用扩展。

加载为原子操作：响应失败保留已有弹幕；后发加载/注入、清空、停止、切换源或释放控制器会使旧服务加载失效。完成后播放、暂停、跳转、样式、过滤和纯文本替代复用现有弹幕时间轴。不持续后台追取分片，不自动重试。

限制为同时两项服务操作、每项120秒、目录响应1MiB、弹幕响应累计8MiB、256分片及50000条输入弹幕；元数据与单条弹幕也有上限。超量或畸形结果会拒绝。本功能适配服务接口，实例可用性及各采集源覆盖由配置的服务决定。
