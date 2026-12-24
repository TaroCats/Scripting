`VideoPlaybackController` plays local files and HTTP(S) media in main App scripts on iOS/iPadOS 17+ and macOS 14+. Use `VideoPlaybackPlayer` for video with built-in controls, or `VideoPlaybackView` for video with your own controls. Keep the controller alive while its view is mounted, then await `dispose()` when finished.

On Mac, the player and queue use the same system, native, and remux backends. Switching to another app keeps a visible video playing. Use the mouse or trackpad to click, double-click, drag, or magnify the video. Display brightness is controlled in macOS. The in-app mini player stays in its script window. System Picture in Picture depends on the active playback source and the result of `getPictureInPictureState()`. The `ExternalDisplayContent` and RealityKit integrations described below are currently available in the iOS/iPadOS app.

## Open and control

```tsx
import { VideoPlaybackPlayer, VideoPlaybackView } from "scripting"

const player = new VideoPlaybackController()
await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
await SharedAudioSession.setActive(true)
await player.open("/path/movie.mkv")
await player.play()
// Render inside your component:
// <VideoPlaybackPlayer controller={player} title="My movie" />
```

`open(source, { backend?, decoder?, headers?, audioOutput?, startTime?, buffering?, resumeCache?, remuxFallbackKey?, externalAudio? })` prepares without automatically playing. Sources are local paths, `file:` URLs or HTTP(S) URLs. File access follows the script's file permissions. Request headers are bounded and must not contain control characters.

Pass `startTime` in seconds to resume seekable media from a saved position. When `open()` resolves, the player is ready at that position. Call `play()` when you want to start. Omit `startTime` or pass `0` to open from the beginning. The start time must be finite, nonnegative, and before the end when the duration is known.

```ts
async function resumePlayback(source: string, savedPosition: number) {
  await player.open(source, { startTime: savedPosition })
  await player.play()
}
```

- `backend: "auto"` uses native playback for ordinary media, system playback for HLS without custom headers, and a system/remux path for supported HDR sources. Declared Profile7 dual-layer sources use native reconstruction. DASH and custom-header requests use the native path. Inspect `mediaInfo.backend` to see the selected path.
- `backend: "native"` requests native decode/output; `decoder` accepts `"auto"`, `"hardware"`, or `"software"`. Hardware requests fail if unavailable. For compatible interlaced 8-bit 4:2:0 H.264 or MPEG‑2, `"auto"` can deinterlace on the GPU after software decoding. Use `"software"` to decode and deinterlace on the CPU. Native playback pauses in the background unless active Picture in Picture or the background-audio preference permits it.
- `backend: "system"` requests system decoding and output. It can select the remux adapter for supported Matroska video and single-layer Dolby Vision Profile5, including MP4; `mediaInfo.backend` then reports `"remux"`. Auto playback uses the same Profile5 adaptation. `backend: "remux"` preserves H.264/HEVC video in a bounded local HLS window. Compatible AAC/AC3/EAC3/ALAC and up to 24-bit FLAC remain compressed; other supported audio, including TrueHD/DTS, is converted to 48 kHz stereo AAC. Seeking within the published, seekable window reuses the current segments when the audio track stays the same. Seeking outside that window or switching audio prepares a new window at the requested source time. System/remux require `decoder: "auto"`. Custom headers are supported by native/remux; explicit system playback rejects headers.

Remux prepares a bounded initial window when opening a source or rebuilding after a seek. Preparation time depends on keyframe spacing and read speed; later bitrate monitoring does not add a full-file scan. During foreground playback without Picture in Picture or external playback, a confirmed failure or persistent stall caused by a later bitrate peak can trigger at most two automatic window rebuilds per opened source. Recovery can briefly buffer and preserves the latest pause/play intent, rate and track selection; a user seek, stop or source change takes priority. Warnings during advancing playback do not interrupt it. Network/TLS failures, unsupported formats and resource limits are not retried this way. Sustained high-bitrate playback still depends on the device and source.

Pass an NFSv3 file URL such as `nfs://192.168.1.10/movies/clip.mkv` to open a readable MKV or MP4 in native playback. The server must export the containing directory and allow the client to read it. `startTime` and `seek()` work with these files. If the server uses explicit NFS and mount service ports, add `nfsport` and `mountport` as query parameters. The device must allow local network access. In the example, enter the NFS URL, leave the request headers, separate audio URL, and cache ID empty, and tap Play URL.

You can also open a shared MKV or MP4 with `smb://192.168.1.10/movies/clip.mkv`. Pass `smbCredentials: { username, password, domain }` to `open()`. The domain or workgroup is optional. Enter credentials in separate fields when using the example. Native playback supports opening at a saved position and seeking on shares that negotiate SMB signing.

Use `player.open(url, { backend: "auto", remuxFallbackKey: versionId })` to try remux first for a direct HTTP(S) MKV with H.264/HEVC, AAC/AC-3 or no audio. Choose a stable key for the file version across playback URL changes. Change the key when the file changes and keep credentials out of it. If remux exceeds its fragment input limit, the App can switch to native at the current or requested position. After native opens successfully, subsequent opens with the same key use native directly while the App runs. The key is scoped to the script. Seeks within available segments stay on remux. Live, Dolby Vision and tracks that need E‑AC‑3 output should use their usual backend selection. This option uses automatic decoding and stereo PCM when switched to native.

Use `play()`, `pause()`, `seek(seconds)`, `stop()` and `dispose()`. `stop()` permits opening another source; `dispose()` is terminal. To replay ended native media, seek to zero before playing. `playbackRate` accepts 0.25–4; `volume` accepts 0–1; `muted` is independent. Configure your script's shared audio session according to its audio policy.

`player.liveSeekableRanges` lists the available positions for system HLS live playback, native HLS EVENT streams, and native HLS with local rewind enabled. Each range uses the same media seconds as `position`, includes its start, and excludes its end. The array can be empty while the window becomes available. Other sources report `null`. Use `await player.seekToLive()` to go to the current live position while keeping play or pause.

Open an HTTP(S) EVENT playlist with `{ backend: "native" }`. Its seekable window grows as the playlist is read. After the stream ends, `duration` contains the final length, `liveSeekableRanges` returns `null`, and the appended media remains seekable.

To enable native rewind, pass `{ backend: "native", liveHistoryBytes: 128 * 1024 * 1024 }` to `open()`. This supports HTTP(S) sliding HLS with H.264 video and AAC audio in fragmented MP4. The integer byte limit is at most 512 MiB and must hold a keyframe interval. Omit `resumeCache` and use the default `startTime`. Rewind uses the AAC track selected at open. The session keeps collecting while paused and releases its cache on stop or replacement. If `seek(seconds)` or `play()` rejects with `livePositionUnavailable`, choose a position in the latest window or use **Go Live**. In the example, turn on **Native HLS live rewind**, tap **Play URL**, then use the scrubber and **Go Live**.

If a system HLS live stream previously offered a seekable window, call `seekToLive()` after a playback error to reopen the same URL and join its current live window. The player keeps the prior play or pause intent. After this rejoin, use the new window and media time.

For a remote sliding HLS stream opened with the native backend, call `seekToLive()` after playback fails. It reopens the same URL with the current request settings and joins the latest window. Playback uses the latest play or pause intent. The returned position belongs to the new timeline, which can start at zero.

Use `await player.setLoopRange({ startTime: 2, endTime: 5 })` to repeat a section of an open local video. The range includes its start and ends before the end boundary. It must be within the video and last at least 0.25 seconds. Enabling the range goes to its start and preserves whether playback was requested. Read the active range with `player.loopRange`. Pass `null` to continue from the current position. Seeking, changing the active audio track, or choosing a built-in subtitle track in system playback clears the loop. In system playback, clear the loop before changing subtitle visibility or replacing the selected built-in subtitle with external subtitles. Direct system playback and supported native H.264 with AAC or no audio can loop. Native loops must fit within the compressed packet budget.

During native playback of supported H.264 files, short seeks can reuse nearby media that is already buffered. The controller's `seek()` method and resume behavior are the same.

`play()` requests playback; it can enter `buffering` while preparing enough media. Observe `state` or its events to determine when playback has actually started. Use `playbackRequested` to keep the pause button available while buffering or seeking.

Use `buffering` to control when playback starts and how far ahead it reads. A video can show its first frame while the player prepares enough media to start.

| Option | Default | Behavior |
| --- | --- | --- |
| `preferredForwardBufferDuration` | 3 | Readiness target in media seconds. Native and remux use it to decide when to start or recover from a stall. |
| `maxBufferDuration` | 30 | Read-ahead high-water mark in media seconds. Native and remux resume reading below half this amount or when more data is needed to start playback. |
| `fastStart` | `false` | Lets native and remux start with less media at the beginning and after seeking. Recovery during playback still uses the regular target. |

For native playback of a non-seekable HTTP(S) MPEG‑TS stream, `fastStart` can also shorten the initial inspection when the stream announces one H.264 or HEVC video track and one or more AAC tracks in a single program. The reported frame rate may be unavailable for these streams. To enable this when opening the stream, use `await player.open(url, { backend: "native", buffering: { fastStart: true } })`.

Use positive finite durations and set the preferred value at or below the maximum. At 2× speed, six seconds of media cover about three seconds of viewing. Native and remux can read ahead while paused in the foreground, within the read-ahead and temporary storage limits. `bufferedUntil` reports continuous playable media, which may cover less than the bytes already downloaded. System playback treats `preferredForwardBufferDuration` as a preference and manages its own reading and storage. Check `mediaInfo.backend` for the backend actually in use.

Leave `Range` and `If-Range` to the player.

On eligible files, an interrupted transfer can resume at the first missing byte. The player makes up to two retries per interruption. A changed file or mismatched offset fails the read. In an `error` event, `readError` can include the stage, FFmpeg code, HTTP status, byte offset and a sanitized FFmpeg message. For example, `Stream ends prematurely` means the response ended before the declared length. Some failures have no associated log line.

`state`, `position`, `duration` and `mediaInfo` are readable properties. Duration can be `null`. Subscribe with `on("state" | "progress" | "ready" | "ended" | "seeked" | "tracks" | "error" | "overlayError" | "interaction", callback)`; each subscription returns an unsubscribe function. Progress is periodic, not a per-frame callback. Await async operations and handle errors. Superseded opens/seeks and operations after disposal reject. A system seek that cannot complete rejects instead of staying pending; handle the error before retrying.

For known video sources, opening rejects video tracks that the system cannot play. During visible foreground system/remux playback, advancing without an initial picture reports an error. Paused preparation, an unmounted view, background audio and external playback are not treated as missing video.

### Play video with separate audio

`await player.open(videoURL, { externalAudio: { source: audioURL, offset: 0.25 } })` uses the first video track and the first external audio track as one item. The video determines the timeline and duration. A positive offset delays audio, while a negative offset skips the beginning of the audio. The default is zero. If the audio covers only part of the video, the remaining interval is silent. An offset with no overlap returns an error.

Use fixed-duration, system-compatible local or HTTP(S) media. Local sources require file access. The player uses the system backend with either `backend: "auto"` or `backend: "system"`. Use the default decoder and audio output. Cached sources and `resumeCache` are unavailable for this combination. The composed item carries the selected video and external audio, so embedded subtitles and chapters are unavailable. A queue can open the pair when selected. Preloading the next pair returns `false`.

Pass request headers for a remote video in `headers` and for a remote audio track in `externalAudio.headers`. A server receiving custom headers must support HTTP byte ranges. The player manages `Range` and `If-Range`. A URL with custom headers can redirect within the same origin.

In the example, fill in **Video URL** and **Separate audio URL**, leave the cache ID empty, then tap **Play URL**. The video header fields and **Audio Authorization** are optional. Try seeking while paused and changing the audio offset before opening again.

### Play interlaced H.264

For supported interlaced H.264 in 8-bit SDR, up to 1920 × 1088, open with `backend: "native"` and `decoder: "software"`. The player uses the field order marked in each decoded frame to display smoother motion. Progressive frames retain their original cadence.

### Hardware playback of H.264 MPEG-TS

Use `await player.open(source, { backend: "native", decoder: "hardware" })` for supported Annex-B H.264 MPEG-TS. This mode covers progressive, 8-bit SDR Constrained Baseline video up to 1920 × 1088 in video range, with no frame reordering. It works with local files and supported HTTP(S) sources. Hardware availability depends on the device.

### Save a local video clip

Open a supported local video, then call `await player.exportClip({ filePath, startTime: 1, endTime: 4 })` to save the specified range as MP4 while keeping your playback position. The system backend supports videos it can save directly as MP4. The native and remux backends support the same formats and selected audio as local recording below. Choose a new absolute file path in an existing writable directory. File access permission is required. The returned path is ready to open or share.

Use the original video's time to mark the range. The player can continue playing or seek while the file is saved. The clip preserves eligible source tracks. Player volume, speed, controls and added subtitles are excluded. Opening another source, stopping or disposing of the player cancels an unfinished export. Export supports one local source at a time.

In the example, use one of the three local clip buttons to open a supported video. Set the start and end times in seconds, then tap **Save MP4 clip to Documents**.

### Record a section during playback

Call `await player.startClipRecording()` at the desired position of a supported local video. For native or remux playback, use H.264 in MP4 or MKV, or SDR HEVC in an `hvc1` MP4 or a compatible MKV. An HEVC MKV must store the video parameter sets in the container and carry a single video layer with no in-band parameter changes. The saved clip keeps the selected AAC, AC-3, or E-AC-3 audio track. Video without audio also works. For HEVC, the group of pictures at the start of the clip must begin with a keyframe that has no leading pictures. Saved HEVC clips use `hvc1` in MP4.

The recording follows media time and continues after a pause. Seeking, changing the native or remux audio track, starting an A–B loop or reaching the end freezes the recorded portion. Read `player.clipRecordingState` or subscribe to `player.on("clipRecording", ({ state }) => …)` for state changes.

Call `await player.finishClipRecording(filePath)` to save the recorded range to a new absolute `.mp4` path. A failed save keeps the range available for retry. Call `player.cancelClipRecording()` to discard it or cancel an unfinished save. Save before stopping, closing the player or opening another source. Native and remux recording save only the selected original audio and video from the local file. Keep the source file in place until saving finishes. Native and remux clips require space for a staging file of up to 64 MiB, including reference frames, in addition to the saved file. The same file permissions as local clip export apply.

In the example, choose **Open local video for native recording**, **Open local video with remux** or **Open local video for clip export** for system playback. Tap **Start clip recording**, play a section, then tap **Save recording to Documents**. You can pause or seek during the test.

## Reuse downloads when resuming

For a remote MKV or MP4, pass `resumeCache: { directory, maxBytes }` to keep downloaded source bytes available across `stop()`, `dispose()` and script runs. Native and remux playback share those bytes. `directory` is an existing absolute directory under Documents that you dedicate to this one media source and account. `maxBytes` is required, in bytes, and must be a positive safe integer. The resume cache has a separate byte quota and can outlive the playback session.

Use the same directory each time you open that source, including after a signed URL renews. Older signatures and file versions count toward the same quota. A new signature starts with no cache hits. Reopening with the same request reuses ranges after a valid HTTPS Range response confirms the file version. The player fetches missing ranges, gives priority to the playback position and container index, and normally evicts the least recently used ranges first. It keeps ranges protected while they are being read. Concurrent opens of a directory with different limits use the existing limit for the active cache, and the conflicting open plays without it.

During playback, native and remux can start the next missing Range while there are still cached bytes available. As the player reads that Range, it saves the data for future sessions within `maxBytes`.

Save `player.position` in your script and supply it as `startTime` on the next `open()`. `getResumeCacheStatus()` reports `enabled`, `hit`, or `bypassed` and the number of source bytes read from disk and the network. Omitting `resumeCache` leaves the directory untouched. Unsupported sources, unavailable directories and denied access use ordinary playback. The resume cache requires the server; use persistent file or offline APIs for offline playback.

You decide when to clear a source's directory. First await `stop()` or `dispose()` for every player using it, then remove the dedicated directory with `FileManager`. Have the script recreate it before the next use. In the runnable example, enter a URL and a **Resume cache ID**, play for a few seconds, select **Stop and save position**, and play again with the same URL and ID. Select **Check resume cache** to see the bytes reused.

## Formats and output

The native path includes MP4/MKV/MOV/WebM demuxing, H.264/HEVC/AV1/VP9 video, and AAC/AC3/EAC3/TrueHD/DTS/FLAC/ALAC/Opus/Vorbis/MP3 audio, subject to supported stream configuration and resource limits. HTTP(S), HLS and DASH are separate source paths. Format names alone do not guarantee every profile, damaged file, DRM stream or output route is playable.

The native backend also supports these file and codec combinations. Leave `decoder` at `"auto"` or choose `"software"`. In the example, tap **Choose media** and select a local file to try playback and seeking.

| File format | Video | Audio |
| --- | --- | --- |
| AVI (`.avi`) | MPEG‑4 Part 2 | MP3 |
| AVI (`.avi`) | Motion JPEG | 16-bit PCM |
| MPEG program stream (`.mpg`, `.mpeg`) | MPEG‑1 or MPEG‑2 | MP2 |
| MXF (`.mxf`) | MPEG‑2 4:2:2 | 24-bit PCM stereo |
| MXF (`.mxf`) | ProRes 422 HQ | 24-bit PCM stereo |
| MXF (`.mxf`) | DNxHD or DNxHR HQX | 24-bit PCM stereo |
| QuickTime (`.mov`) | DNxHR HQX | 24-bit PCM stereo |
| QuickTime (`.mov`) | QuickTime Animation (24-bit RGB) | 16-bit PCM stereo |
| Matroska (`.mkv`) | FFV1 10-bit 4:2:2 | 24-bit PCM stereo |
| DVD video file (`.vob`) | MPEG‑2 | LPCM or AC‑3 |
| Unencrypted local DVD image (`.iso`) | MPEG‑2 | AC‑3 |
| Unencrypted local DVD directory (`VIDEO_TS`) | MPEG‑2 | AC‑3 |
| MPEG transport stream (`.ts`) | H.264 | AAC-LC carried in LATM |
| Blu-ray transport stream (`.m2ts`) | H.264 | LPCM stereo or 5.1 |
| Unencrypted local Blu-ray image (`.iso`) | H.264 | AC‑3 |
| Unencrypted local Blu-ray directory (`BDMV`) | H.264 | AC‑3 |
| FLV (`.flv`) | H.264 or Sorenson Spark (FLV1) | AAC with H.264, MP3 with FLV1 |
| FLV (`.flv`) | On2 VP6 | Speex |
| ASF (`.wmv`, `.asf`) | Windows Media Video 7 (WMV1) | Windows Media Audio 1 (WMA1) |
| ASF (`.wmv`, `.asf`) | Windows Media Video 8 (WMV2) | Windows Media Audio 2 (WMA2) |
| ASF (`.wmv`, `.asf`) | Windows Media Video 9 (WMV3) | Windows Media Audio 2 (WMA2) |
| ASF or local fragmented MP4 (`.ism`) | VC‑1 | WMA Pro |
| WebM (`.webm`) | VP8 | Opus |
| Ogg (`.ogg`, `.ogv`) | Theora | Vorbis |
| 3GP (`.3gp`) | H.263 | AMR-NB |
| RealMedia (`.rm`, `.rmvb`) | RV30 or RV40 | Cook |

For audio-only sources, native playback also supports WAV with IMA or Microsoft ADPCM, Wave64 (`.w64`) with 24-bit PCM, AIFF with 16-bit or 24-bit big-endian PCM, CAF with ALAC or big-endian 32-bit floating-point PCM, AU with A-law or μ-law, AMR-NB (`.amr`), AMR-WB (`.awb`), Ogg Speex (`.spx`), Ogg Opus (`.opus`), WavPack (`.wv`), APE (`.ape`), TTA (`.tta`), WMA Lossless (`.wma`), and Cook audio in RealMedia (`.rm`). Audio-only MPEG-TS files can carry HE-AAC in LATM. MPEG-TS tracks must be declared as AAC-LATM in the program map. Use the same `open()`, `play()` and `seek()` calls.

For an unencrypted local DVD ISO, choose the file with **Choose media**. For an unpacked DVD, select the `VIDEO_TS` directory itself with **Choose BDMV or VIDEO_TS folder**. Pass either authorized path to `open()` with the default backend or `backend: "native"`. The default is title 1. Read the selected title and total title count from `mediaInfo.dvd`, then reopen the same source with `{ dvdTitle: 2 }` to choose title 2. The player supports continuous, single-angle titles. Use `mediaInfo.chapters` to jump to a chapter, `startTime` to resume within the selected title, and the subtitle menu or `selectSubtitleTrack()` to select its bitmap subtitles. Read the new tracks and chapters after changing titles. DVD menu navigation is currently unavailable.

To play a Blu-ray ISO, pass its authorized local file path to `open()`. For a Blu-ray directory, select the `BDMV` folder itself with `DocumentPicker.pickDirectory()` and pass the returned path. The example provides **Choose BDMV or VIDEO_TS folder** for this. Both sources use the default backend or `backend: "native"`.

The player opens the longest title by default. `mediaInfo.bluRay` reports the selected `playlist` and a `titles` list with each title’s `playlist`, `duration` in seconds, and `chapterCount`. To switch, open the same source with `{ bluRayPlaylist: title.playlist }`. Read the new `chapters` and `tracks` after opening it. The example shows title buttons when multiple titles are available. You can select embedded PGS tracks as primary or secondary subtitles. Disc menu navigation is currently unavailable.

Explicit native playback does not currently reconstruct single-layer Dolby Vision Profile5/8. Use auto, system or remux for these sources; ordinary native PQ/HLG support does not imply Dolby Vision support.

`mediaInfo.audioTranscoded` identifies compatibility conversion; `preservesCompressedAudio`, `outputAudioCodec`, `outputAudioChannels` and `outputAudioSampleRate` describe the output separately from the original track information. Converted AAC is lossy stereo and does not preserve Atmos/DTS:X objects.

Native audio defaults to stereo PCM. Set `audioOutput: "multichannel"` for native output to preserve supported layouts up to eight channels; unknown/unsupported layouts fail explicitly. System/remux requests reject this option. Default stereo/multichannel decoding of a source labeled Atmos or DTS:X does not preserve object-based output. For supported TrueHD Atmos objects, use the explicit spatial mode below. Explicit native playback supports 10-bit BT.2020 PQ/HLG and forwards supported HDR10+ per-frame metadata to the system renderer for display adaptation; automatic selection keeps its system/remux policy for ordinary HDR and single-layer Dolby Vision. System HDR10/HLG/Dolby behavior depends on the source, OS, display and audio route. The remux path accepts single-layer Dolby Vision profiles 5/8 where the system can play them. Supported Profile7 MEL/FEL sources use native reconstruction with combined or separate base/enhancement tracks, including in-band enhancement configuration. Automatic selection also uses this path. Explicit system/remux requests for dual-layer files are rejected; missing or mismatched layers fail explicitly. TrueHD Atmos passthrough and profile conversion are not provided. Actual HDR10+ rendering depends on the OS and output route; forwarded metadata alone does not certify the display. `getCapabilities()` reports implementation boundaries; it cannot certify the connected display/receiver.

For reconstructed Profile7, `mediaInfo.dolbyVisionReconstructed` confirms layer composition, `dolbyVisionLayers` identifies `combined`/`separate` input, and `dolbyVisionEnhancement` reports `mel`/`fel`. Output is `hdrOutput: "linearBT2020"`; it preserves floating-point HDR pictures rather than the original Dolby bitstream. `getCapabilities().native.dualLayerDolbyAvailable` reports component availability. The supported input uses 10-bit HEVC layers, 12-bit VDR and standard single-partition mappings; unsupported configurations fail instead of displaying only the base layer. Use `decoder: "software"` for HEVC variants the device cannot decode in hardware.

`MediaProbe.inspect(source)` reads tracks, codecs, resolution, frame rate, bitrate, bit depth when known, chapters and metadata without starting playback. Dolby configuration and spatial-format labels describe the source, not verified output. System playback also exposes available track format details, common metadata and chapters. Details the system does not expose remain absent; ambiguous alternative audio options are not assigned another track’s channel information. Probe IDs are local to that inspection. To select playback tracks, use IDs from that controller's `getTracks()`; IDs expire after opening another source.

## Picture adjustments

For supported local SDR video, call `await player.setVideoAdjustments({ saturation: 0.6, brightness: 0.12, contrast: 1.15 })`. Saturation ranges from 0 to 2 and defaults to 1. Brightness ranges from −1 to 1 and defaults to 0. Contrast ranges from 0 to 4 and defaults to 1. Omitting a value uses its default. Pass `{}` to restore the original picture. The picture updates while paused and the playback position stays the same.

On supported GPUs, open a local 8-bit BT.709 H.264 video with `{ backend: "native", upscaling: "metalFX" }` to use MetalFX spatial upscaling. The input must have square pixels and be no larger than 1920 × 1080 at 30 fps. Output is up to twice the input size, limited to 2560 × 1440. During playback the player may display an original frame while scaled surfaces are still in use. Omit `upscaling` for the default scaling.

The system backend supports local SDR files. The native backend supports progressive 8-bit H.264 up to 1920 × 1088. Software decoding accepts BT.709 or unspecified color. Hardware decoding requires 8-bit output with explicit BT.709 color information. The remux backend supports local single-track 8-bit H.264 up to 1920 × 1088 with BT.709 or unspecified color. Remux adjustments apply in the app and on an external screen presented by the app, at up to 60 fps. System Picture in Picture and AirPlay show the original colors. In the example, open a supported file with **Open local video for clip export**, **Open local SDR video for native adjustments**, **Open local BT.709 video with hardware decoding**, or **Open local video with remux**, then tap **Try SDR picture adjustments** or **Restore original picture**. Exit an active A–B loop before changing the settings. Capturing the current frame uses the adjusted picture. Independent frame extraction and clip exports use the original media.

## Tracks and subtitles

On iOS/iPadOS 26+ and macOS 26+, `await player.translatePrimarySubtitles({ source: "en", target: "zh-Hans" })` translates the primary text subtitles using installed language models. Open a video and load SRT, WebVTT, ASS/SSA, or timed text subtitles first. In native or remux playback of a local video, you can also select an embedded SubRip, WebVTT, MP4 timed text (tx3g), or MKV ASS/SSA track as the primary subtitles. The returned number is the number of translated cues. When the translation finishes, the player replaces the secondary subtitles and keeps each cue's original time range. Playback and seeking can continue while the translation runs. Changing or clearing the primary subtitles clears their completed translation. A secondary subtitle you selected separately stays visible. The **Try offline English to Chinese subtitles** example loads two sample cues. To try your own embedded track, open a local video with the native or remux button, select its English subtitle track in the player’s subtitle menu, then tap **Translate selected English subtitles**. Both examples require the English and Simplified Chinese models on the device.

For a remote file opened with the native or remux backend, select an embedded WebVTT or timed text (tx3g) track in MP4, or a SubRip, ASS, or SSA track in MKV. Native playback also supports embedded WebVTT in WebM. For ASS/SSA, the primary track keeps its original effects. The secondary track shows translated dialogue as plain text. The HTTP(S) source must support byte ranges. MP4 needs a complete subtitle sample index. MKV and WebM need Cues for the selected subtitle track with durations and cluster positions. The player uses a relative block position when available. Otherwise, it checks the indexed cluster, up to 8 MiB, for an exact subtitle match. The translation follows playback as secondary subtitles. The method returns the number of cues translated in the first window, which can be zero during a gap. Seeking clears the old window and updates the translation at the new position. Changing the secondary subtitle delay updates the translation window even while paused. If a delay change supersedes the first window, the initial translation request is cancelled. Changing the primary track, choosing a different secondary track, clearing either subtitle slot, or changing the source stops rolling translation.

On iOS/iPadOS 27+ and macOS 27+, `await player.setSpeechSubtitles({ language: "en-US", downloadIfNeeded: true })` generates subtitles from the selected audio track of local media opened with `backend: "native"` and stereo output. Call it before `open()` to start at the beginning of the selected chapter or saved position. If media is already open, recognition starts with the next audio the player prepares. The system downloads the language model only when `downloadIfNeeded` is `true`. Recognition runs on the device and uses the file’s audio. It follows seeking and track changes, pauses during an A–B loop, and displays the text in the secondary subtitle slot. `setSpeechSubtitles(null)`, choosing another secondary subtitle, or stopping playback turns it off.

Pass `targetLanguage` to translate recognized speech on the device, for example `await player.setSpeechSubtitles({ language: "en-US", targetLanguage: "zh-Hans" })`. Choose any pair supported by the device and install its translation languages in advance. `downloadIfNeeded` applies to the speech recognition model. The translation appears as secondary subtitles as it becomes available, with the original speech timing. Subsequent seeks and audio track changes clear the previous translation.

In the example, tap **Play local video with English speech subtitles** and choose an English video. Try seeking or selecting a different spoken audio track, then tap **Turn off speech subtitles** while playback continues.

`getTracks()` sets `closedCaption: true` on recognized closed-caption tracks. Select them with `selectSubtitleTrack(id)` like other subtitle tracks. Native playback supports separate CEA-608 tracks in MOV files.

Native playback also discovers in-band CEA-608 fields and CEA-708 digital services when it decodes video carrying A53 caption data. Refresh the list on the `tracks` event. Select any available field or service as the primary or secondary subtitle. CEA-708 services use the video's text subtitle appearance and layout. After a seek, captions appear once the player receives an update that can restore the caption text.

Use `selectAudioTrack(id)` and `selectSubtitleTrack(id | null)`. Native/remux subtitles use a separate bounded reader; backward seeks may require rescanning sparse sources and can fail on resource/time limits. System track selection follows the source's available media-selection groups.

Pass `"secondary"` as the final argument to `selectSubtitleTrack`, `loadSubtitles`, `loadSubtitleFile`, `setSubtitleStyle` or `clearSubtitles` to use the second slot. For example, `await player.loadSubtitleFile(path, undefined, "secondary")` shows another language above the main caption. Set `secondarySubtitleDelay` and `secondarySubtitlesEnabled` independently. Native and remux support a second embedded track. System playback supports external or text subtitles in the second slot. Open the subtitle menu to change or clear either slot.

Choose **Use System Caption Appearance** in the subtitle menu or set `player.useSystemCaptionAppearance = true`. Custom text subtitles in both slots use the device’s caption colors, fonts, size, and background. When device settings allow subtitle content to override a value, explicit caption or script styling still applies. Bitmap subtitles and authored ASS artwork keep their original presentation. Turn the option off to return to the player’s subtitle style.

Embedded ASS/SSA subtitles in MKV files automatically use supported TrueType or OpenType fonts attached to the same file.

Use `loadWordSubtitles(cues, slot?)` after opening media to underline each word at its timestamp. A cue contains a `words` array of `{ text, startTime, endTime }` objects. Times are in media seconds. Cues and words must be ordered and their time ranges must be non-overlapping. Include spaces and punctuation in `text` where they belong. The entire line stays visible through gaps between words. The selected slot's subtitle delay, appearance and visibility still apply. The runnable example adds a timed caption at the current position.

A timed document can contain up to 10,000 cues, 128 words per cue, 50,000 words in total, and 2 MiB of text with up to 4 KiB per cue. Use `clearSubtitles(slot?)` to remove it.

```ts
await player.loadSubtitles(srtText, "srt") // srt, vtt, ass, ssa
player.subtitleDelay = 0.4 // positive values display cues later
player.setSubtitleStyle({ fontSize: 28, color: "#FFFF00", position: "bottom" })
player.subtitlesEnabled = true
await player.loadSubtitleFile("/path/captions.sup")
await player.loadSubtitleFile("/path/captions.idx") // keep the sibling .sub beside it
player.clearSubtitles()
```

SRT displays plain text, removing basic markup. Text and local-file WebVTT support STYLE `::cue` and `::cue(.class)` with color/background-color, local font-family, px/em/percent font-size, normal/bold font-weight, normal/italic font-style and none/underline text-decoration. Cue line/position/size/align/vertical settings and REGION width/lines/anchors are supported; scrolling regions update without animation. Inline b/i/u/c/v/lang tags are supported. Other CSS, selectors and markup reject explicitly. Embedded WebVTT in Matroska and MP4 (`wvtt`, including fragmented MP4) also preserves these cue settings, inline styles and header styles when present in the source. MP4 supports multiple cues per sample and empty samples that clear subtitles. Unsupported embedded packet layouts or styling return an error; MP4 cue-time extensions (`ctim`) are not supported. ASS/SSA preserve authored styles by default; explicit font/color/position changes apply to ordinary dialogue while positioned signs retain source layout. `assFontScale` accepts 0.5–3. Bitmap subtitles retain their authored pixels. Use UTF-8 for external text subtitle files. Local subtitle files support SRT/VTT/ASS/SSA, PGS `.sup` and VobSub `.idx`/`.sub`. Import both VobSub files together. Loading external subtitles disables the selected embedded subtitle; opening/stopping a source clears overlays.

Text subtitles allow 8 MiB/50000 cues; ASS allows 2 MiB/10000 events and at most 32 simultaneous events. Text lookup displays at most 128 active cues. Rendering has pixel, cache and composition budgets; streamed reads also have deadlines. Bitmap subtitles have no automatically generated spoken text. Physical VoiceOver usability must be checked in your finished UI.

For local MP4 videos, native and remux playback can select an embedded timed-text (`tx3g`) track from `getTracks()` using `selectSubtitleTrack()`.

## Danmaku

```ts
await player.loadDanmaku([{ id: "one", time: 2, text: "Hello", mode: "scroll", color: "#FFFFFF", fontSize: 24 }])
await player.injectDanmaku([{ time: player.position + 1, text: "New comment", mode: "top" }])
player.setDanmakuStyle({ speed: 1, area: 0.5, blockedWords: ["spoiler"], blockedAuthors: ["blocked-id"] })
player.danmakuOpacity = 0.8
player.danmakuEnabled = false
```

Modes are `scroll` (right to left), `reverse` (left to right), `top`, `bottom` and `animated`. Time, pause, seek and rate follow media playback. Speed accepts 0.4–2; area accepts 0.1–1; opacity accepts 0–1. Load at most 50000 comments/8 MiB, inject at most 1024 per call, and use at most 512 characters per comment. Crowded lanes or oversized text can be omitted to keep rendering bounded. Filtering uses plain case-insensitive substring matching and author IDs. Authored keyframe animation uses the structure below; third-party script animation is unsupported. Reduce Motion suppresses scrolling and animated comments. `getActiveDanmaku()` provides up to 64 active unblocked texts for an accessible alternative; moving comments do not continuously announce themselves.

Import a local UTF-8 file or a text document:

```ts
const report = await player.loadDanmakuFile("/comments.xml")
await player.loadDanmakuText(JSON.stringify([{ time: 1, text: "Hello", mode: "reverse" }]), "json")
console.log(report.format, report.loaded, report.skipped, report.unsupportedModes)
```

JSON uses the same comment array as `loadDanmaku`. XML accepts Bilibili-compatible `i/d` documents and dandanplay `ArrayOfVisualDmItem` documents. Bilibili modes 1/4/5/6 map to scroll/bottom/top/reverse. Advanced, script and other unknown XML modes are skipped and reported; their payloads are never executed. Files must be regular UTF-8 `.json` or `.xml` files up to 8 MiB; pass the optional `format` to read another extension. Malformed documents reject without replacing current comments. A later load, injection, clear or media source change supersedes an earlier import.


For authored motion, use `animated` with normalized text-center coordinates:

```ts
await player.injectDanmaku([{ time: 3, text: "Hello", mode: "animated", animation: [
  { at: 0, x: 0.2, y: 0.3, opacity: 0 },
  { at: 2, x: 0.8, y: 0.6, opacity: 1, rotation: 90, scale: 1.5 },
] }])
```

Use 2–32 keyframes with strictly increasing `at` values. Start at 0 and end at 0.1–20 seconds relative to the comment. `x`/`y` range from 0 to 1, opacity from 0 to 1, rotation from -3600 to 3600 degrees, and scale from 0.25 to 4. Appearance defaults to opacity 1, rotation 0 and scale 1. Values interpolate linearly with media time; ordinary danmaku speed does not stretch the animation. Animated text uses authored positioning and can overlap other comments. A document may contain at most 100000 keyframes within its 8 MiB budget. Supply `animation` only with `animated`; malformed animation rejects atomically. The same structure is accepted in JSON imports, while Bilibili mode 7 and script modes remain skipped and reported.


## Background audio

```ts
await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
await SharedAudioSession.setActive(true)
player.backgroundAudioEnabled = true
player.on("backgroundAudio", value => console.log(value.videoSuspended))
player.on("backgroundAudioError", value => console.log(value.message))
```

The preference defaults to `false`; your script owns the shared audio-session configuration. For native media with a selected audio track, enabling it switches to audio-only decoding when the App becomes inactive and restores video at the current media time on return. Pause, rate and source-time seeks retain their normal meaning. `mediaInfo.videoSuspended` and native playback snapshots report the current mode; it does not mean sound is currently audible. Screenshots/current-frame reads may be unavailable while video is suspended.

Active Picture in Picture takes priority and keeps video running. Closing its window can continue as background audio when this preference is enabled. Opening another native source in the background requires this preference and an audio track; preparation interrupted while switching to the background can reject and be retried. System/remux playback requests the system’s best effort to continue, and restores its automatic policy when disabled. Device, audio-session and OS restrictions still apply. Disabling the preference in the background pauses playback when there is no active Picture in Picture window. The optional control menu also exposes the preference. The background preference retains the selected audio output mode. Default stereo and multichannel output do not preserve Atmos/DTS:X objects; see the explicit object mode below.

## Picture in Picture

Open video and keep its `VideoPlaybackView` mounted. Check `player.getPictureInPictureState()` for actual `supported`, `possible` and `active` values. The optional control menu includes Picture in Picture when the platform supports it.

```ts
const off = player.on("pictureInPicture", state => console.log(state.active))
if (player.getPictureInPictureState().possible) await player.startPictureInPicture()
player.stopPictureInPicture()
off()
```

Starting resolves when the system activates its window, and rejects if unavailable, cancelled, timed out or replaced. There is no automatic start. Native, system and remux video reuse their playback output. Native playback may continue in the background while Picture in Picture is active; it pauses on entering the background without an active window. For audio without a floating window, use the background-audio preference below. Handle `pictureInPictureRestoreRequested` by returning to the page containing the video view; restore success depends on that view being mounted. `pictureInPictureError` reports a message. Replacing media, stopping or disposing the controller closes its window. Availability varies by device and current playback state.

With the `remux` backend, the floating window shows one embedded SubRip, WebVTT, MP4 timed-text or ASS/SSA track as plain text, using the system caption appearance and source timing. The enabled primary track takes priority. If it is disabled, cleared, or unsupported in the floating window, the player uses the enabled secondary track when supported. Custom styling and delay, external and image subtitles, danmaku, and app controls stay in the playback view.

For supported local SDR or HDR10 files on the `native` backend, load SRT, WebVTT, ASS or SSA into the primary subtitle slot to show it in Picture in Picture. ASS and SSA keep their authored styling and animation. Explicit `setSubtitleStyle()` settings also apply to ASS/SSA dialogue in the floating window. Use `selectSubtitleTrack()` for indexed ASS/SSA or PGS primary tracks in local MKV files. Indexed ASS/SSA uses the file’s supported font attachments. PGS keeps its original positions and also supports local `.sup` files loaded with `loadSubtitleFile`. Changing or hiding the subtitle refreshes the current frame at the same position, including while paused. A snapshot taken during native Picture in Picture can include the displayed subtitle. Independent frame extraction gives the original video frame.

## Images and raw frames

`await snapshot()` returns the video image without overlays/controls. For system and remux playback, the image is generated for the current media time. Unavailable or protected images can reject. `await extractFrame(seconds)` independently decodes the first frame covering or following that time; the returned frame reports its actual presentation time. Native PQ/HLG extraction preserves supported 10-bit pixels and color metadata. Supported Profile7 extraction returns reconstructed HDR pictures. Other unsupported Dolby configurations and protected images can still reject.

`copyCurrentFrame()` returns a current native/system/remux frame, or `null` while a frame is unavailable. Native displayed-frame readback requires iOS/iPadOS 17.4+ and paused playback; call `pause()` before reading it. Its exact presentation time is `null` when the renderer cannot report it; remux times refer to the original source. A `VideoFrame` exposes dimensions, pixel format, planes, `copyPlane(index)` and `toImage()`. Use `toImage({ dynamicRange: "hdr" })` to preserve highlight values in a half-float extended-linear BT.2020 image; ordinary calls keep the existing image conversion. Subsequent image encoding controls whether that range is retained. Plane copies support BGRA/ARGB/RGBA/ABGR, RGBA-half, NV12 and P010, retain row stride and zero-fill padding. Software output selects its layout by picture size and precision: UHD-sized 8-bit SDR can use NV12, and supported 10-bit SDR uses P010 to retain its precision; smaller 8-bit pictures keep the existing BGRA path. Read `pixelFormat`, `planeCount` and `bytesPerRow` before interpreting plane data. Other native formats can reject plane copying. Always call `frame.dispose()` promptly: each controller permits only two live frames and a 64 MiB frame budget, with one image/extraction operation at a time. Controller disposal invalidates its frames.

`pixelFormat` uses FourCC values: `420v`/`420f` mean video/full-range NV12; `x420`/`xf20` mean video/full-range P010. Both have a Y plane followed by interleaved CbCr. P010 stores each sample in a little-endian unsigned 16-bit value with its 10 valid bits in the high bits (shift right by 6 to read the sample).

## Player and custom views

`VideoPlaybackView` has no built-in control bar. Mount one surface per controller. `videoGravity` accepts `resizeAspect`, `resizeAspectFill` or `resize`; `rotation`, `mirrored` and `zoom` (1–8) affect the video. Subtitles/danmaku remain upright in the viewport.

Opt in with `gestures: true`: single tap toggles playback; double tap seeks ±10 seconds according to the horizontal half; horizontal pan seeks; vertical pan adjusts player volume on the right and temporary screen brightness on the left; long press temporarily uses 2×; pinch zooms. Temporary brightness/rate are restored when the surface detaches if they have not been changed elsewhere. Screen-brightness behavior depends on the device. Equivalent play/pause/seek accessibility actions are exposed. Provide visible controls as well; test touch, focus and VoiceOver on your target devices.

`VideoPlaybackPlayer` combines video and an overlay with play/pause, skip, a continuous seek bar, time, speed, subtitles, audio tracks, chapters, danmaku, volume, background audio and Picture in Picture where available. Tap the picture to show or hide controls. Controls hide after three seconds of playback and remain visible while paused, loading, buffering or using VoiceOver. On iPhone and iPad, the full-screen button requests landscape for the current window and restores its previous orientation on exit. On Mac, the video and controls open in a separate full-screen window. Press Esc or click Exit Full Screen to return to the embedded player without reopening the media. Drag the seek bar to see the target time and a frame preview when available, then release to jump. Local videos can show previews away from the playhead. Remote videos can use nearby frames the player already has. For remote MP4 and MKV using the native or remux backend with `resumeCache`, previews can also use cached data for the current version. When the required data is missing, the player shows the target time. Previews make no additional network requests. Full-screen changes are unavailable while Picture in Picture is active.

Choose **Play in mini player** in More options to keep the same video and position in a small window within the app. Use its buttons to pause or resume, restore the player or close the window. Leaving the player page can keep the small window visible while the script is running. Closing the window pauses playback. Stopping the player or leaving the script closes the window.

To show video on an external display while keeping the controls on the device, pass the same controller to the local `VideoPlaybackPlayer` and a `VideoPlaybackView` inside `ExternalDisplayContent`. Video moves to the connected display while it is presenting. Disabling or disconnecting the display returns the picture to the device at the current position. Active Picture in Picture, an in-app mini player, or a RealityView that uses the controller keeps its video output.

It accepts `controller`, `title`, optional `queue`, `language: "en" | "zh"`, `onError`, `autoHideDelay` (seconds; `0` disables hiding), `showFullscreenButton`, and `onFullscreenChange`. `topTrailing` and `bottomTrailing` accept additional views. The video transform options and ordinary view modifiers are also supported. `gestures: false` disables seek/volume/brightness/long-press/pinch gestures while keeping tap-to-show controls. Set a frame when embedding it in a scrolling page. The component does not open/dispose the controller or configure the audio session.

```tsx
<VideoPlaybackPlayer
  controller={player}
  title="My movie"
  autoHideDelay={3}
  frame={{ height: 260 }}
  onError={error => console.log(String(error))}
/>
```

For a completely custom interface, render `VideoPlaybackView`, call the controller methods from your buttons, and subscribe to `state`/`progress`. Unsubscribe when the component unmounts. Do not mount the pure view alongside `VideoPlaybackPlayer` with the same controller.

## Playlist and history

`VideoPlaybackQueue`, `VideoPlaybackQueueItem` and `VideoPlaybackHistoryEntry` are available globally.

```ts
const queue = new VideoPlaybackQueue(player, [
  { id: "episode-1", source: "/path/1.mkv" },
  { id: "episode-2", source: "/path/2.mkv" },
])
queue.importHistory(savedHistory)
await queue.select(0) // resume when valid, then play
await queue.next()
queue.repeat = "all" // none, all, one
const history = queue.exportHistory() // persist with your chosen storage
queue.dispose() // removes queue listeners; caller still owns player
await player.dispose()
```

Playlists/history support 1000 items with unique IDs. `autoAdvance` defaults to true. `select(index, { autoplay?, resume? })`, `previous()`, `next()` and `replace(items)` are async. A later selection/replacement supersedes an earlier one. Queue errors from automatic advancement are delivered through `queue.onError`; provide a handler. Resume is attempted only for a known duration and a saved point before the end. History stays in memory until your script saves it. Neither the view nor controller silently writes a library/history database.


## Persistent files and offline playback

`await VideoPlaybackCache.open({ identifier?, maximumBytes?, maximumEntryBytes? })` opens a private cache for the current saved script. Save temporary scripts before using persistent caching. The identifier defaults to `"default"`. Capacity defaults to 1 GiB and the single-file limit to the smaller of 512 MiB and that capacity. Total capacity supports 1 MiB–32 GiB. Reopening the same identifier requires the same limits.

`prepare(url, { headers? })` downloads a complete HTTP(S) media file or reuses its ready entry. `resolve(url, { headers? })` only looks up a ready file and returns `null` on a miss. URL and headers identify the entry; changed credentials do not reuse another request's file. Ready entries remain until removed, cleared or evicted. These methods use the saved copy without checking the server for updates. Interrupted downloads discard the partial file. `prepare`/`resolve` do not accept streaming manifests. Use `prepareHLS`/`resolveHLS` or `prepareDASH`/`resolveDASH` below for supported HLS/DASH VOD. Protected stream licenses are not downloaded.

```ts
const cache = await VideoPlaybackCache.open({ identifier: "movies" })
const url = "https://example.com/movie.mp4"
const source = await cache.resolve(url) ?? await cache.prepare(url)
await player.open(source, { backend: "auto" })
await source.dispose()
await player.play()
```

An opened player keeps its own hold on the file until stop, disposal or source replacement, so releasing `source` does not interrupt playback. Opening cached media follows normal local file permissions. Cached sources belong to their script and reject header overrides when passed to `player.open`.

`getStatus()` reports completed and pending bytes, reserved capacity, entry counts and limits. `getEntries()` lists keys, sizes and Unix timestamps. `remove(key)` returns `false` for a protected entry. `clear()` removes unheld complete files and returns their count. Release unused source handles before clearing; active players keep their files. `cancel()` stops this manager's pending operations. `await dispose()` also releases its source handles while preserving ready files and opened players.

## Preloading the next item

Call `await queue.preloadNext()` while the current item is playing or paused. With no cache configured, the queue can prepare the next video for a faster switch. This includes direct system playback and supported on-demand HLS, or a compatible local MP4 or MKV at the beginning with `backend: "native"`, automatic decoding, and stereo audio. The queue keeps one prepared item and preserves the current video's playback state. The method returns `false` for unsupported options or rejects if preparation fails. Selecting the item still uses the usual open path when a prepared item is unavailable. Dispose the queue when finished to release its preparation.

Set `queue.cache = cache` to have `preloadNext()` download an eligible file instead. Selection uses the ready cached file when available and otherwise opens the original source. Setting the cache by itself only enables lookups. Playlist items and exported history keep their original sources.

```ts
queue.cache = cache
await queue.preloadNext()
await queue.next()
// Page cleanup:
queue.dispose()
await player.dispose()
await cache.dispose()
```

## Adjust HDR output

For an open native video, use `await player.setToneMapping({ mode: "reinhard", exposureEV: 0, whitePoint: 16 })` to map supported PQ, HLG or reconstructed Profile7 HDR pictures to SDR. `exposureEV` ranges from -8 to 8; `whitePoint` ranges from 0.25 to 256, relative to a 203-nit reference white. Defaults are 0 and 16. This is a global mapping; SDR pictures remain unchanged. Use `await player.setToneMapping({ mode: "system" })` to restore the original output, with no extra parameters. System/remux playback rejects this operation.

Settings persist across seeking and pause, and reset when another source opens. Read `mediaInfo.toneMappingMode`, `toneMappingApplied`, `toneMappingExposureEV` and `toneMappingWhitePoint`; `hdrOutput` describes the actual output while track color information still describes the source. Snapshots and current frames reflect mapped playback. Independent `extractFrame()` keeps the original HDR pictures. `getCapabilities().nativeToneMapping` reports available modes. Optional controls offer original HDR / SDR mapping for supported native HDR sources. This does not certify the display’s color accuracy.

## TrueHD object audio output

To let the player choose the backend while preferring object audio for a file, use `await player.open(source, { backend: "auto", audioOutput: "spatial" })`. Compatible dual-layer Dolby Vision uses native reconstruction. If object audio is incompatible, the player can use stereo or an appropriate system/remux path. Use automatic decoding with this combination. Read `mediaInfo.backend` and `mediaInfo.outputSpatialLayout` for the actual result.

Use `await player.open(source, { backend: "native", audioOutput: "spatial" })` for supported 48 kHz TrueHD Atmos object tracks in Matroska/MKV sources. This renders the objects into a 12-channel 7.1.4 PCM bed. It changes the playback output; it does not change the source file or pass through the original compressed TrueHD bitstream. Default stereo output and the existing multichannel mode remain unchanged. DTS:X standard height output is described below; dynamic DTS:X objects and IMAX presentations are not provided.

When a file starts with an ordinary AC-3 or AAC track, spatial mode can select a later TrueHD Atmos or supported DTS:X track. Check the selected audio track in `mediaInfo.tracks` after opening.

`mediaInfo.objectAudioDecoded` confirms object-derived PCM; `outputSpatialLayout` is `"7.1.4"`, and `outputAudioChannels` / `outputAudioSampleRate` report the actual output. Tracks continue to describe the source. `getCapabilities().nativeObjectAudioFormats` and `nativeSpatialOutputLayouts` report available implementation support. The connected route controls actual spatial playback; `spatialAudio` remains `null` when that route result is unknown. Configure `SharedAudioSession` for your playback use.

Seek, pause, track selection and background-audio preferences retain the selected mode. Select another supported object track when changing audio; incompatible tracks reject. Sources without objects, damaged data, unsupported object controls or container trimming reject explicitly. Availability on a particular device/output route can still vary; output metadata alone does not certify headphones or an Atmos receiver.

## DTS:X standard height output

Use `await player.open(source, { backend: "native", audioOutput: "spatial" })` for supported 48 kHz DTS:X standard presentations. Output is 12-channel 7.1.4 PCM with the source height channels and their supported speaker positions; it is not compressed DTS passthrough or dynamic-object/IMAX rendering. Default stereo and multichannel behavior remains unchanged.

`mediaInfo.heightAudioDecoded` becomes `true` after actual decoded heights reach PCM output. `objectAudioDecoded` remains `false` for this channel presentation, `outputSpatialLayout` is `"7.1.4"`, and `spatialAudio` remains `null` when the route result is unknown. `getCapabilities().nativeHeightAudioFormats` lists `"dtsXStandard"` when the implementation is available. These values do not certify an external receiver or headphones.

The decoder retains its normal initial 512-sample filter warmup after opening or seeking. This preserves the initial PCM and time; those warmup heights do not count as actual decoded height output. A source that ends without real height output rejects. Missing/corrupt extensions, unsupported layouts, IMAX and discontinuous timestamps reject rather than silently switching to a bed-only path. Pause, seek, supported audio-track changes, Picture in Picture and the background-audio preference retain the chosen output mode.

## HLS VOD offline files

`prepareHLS(url, { headers?, maximumBitRate? })` saves a complete, unencrypted, self-contained HLS VOD as a local media file. It accepts MPEG-TS segments or fragmented MP4 with one initialization segment, and requires a finite playlist with `ENDLIST`. For a master playlist, it selects the highest supported self-contained variant within `maximumBitRate` (bits per second), or the highest when omitted. `maximumBitRate` requires a master playlist; it is a variant-selection limit, not a network speed limit.

```ts
const cache = await VideoPlaybackCache.open({ identifier: "offline" })
const options = { maximumBitRate: 4_000_000 }
const preparing = cache.prepareHLS("https://example.com/master.m3u8", options)
// While preparing, poll cache.getStatus() from your UI as needed.
const source = await preparing
await player.open(source)
await source.dispose() // the player keeps its own file lease
// After a restart, including without a network connection:
const saved = await cache.resolveHLS("https://example.com/master.m3u8", options)
if (saved) { await player.open(saved); await saved.dispose() }
```

`resolveHLS` never downloads; URL, headers and bitrate option must match the original preparation. `getStatus()` reports `hlsPreparing`, `downloadedSegments`, `totalSegments` and the existing `pendingBytes`. Segment totals remain zero while resolving the playlist and reset when a preparation finishes. Progress aggregates active preparations; completion is the resolution of `prepareHLS`.

`cancel`, `dispose`, capacity limits, active-file protection and cleanup follow the existing cache API. Preparation has a 30-minute resource deadline. Ready files can play offline; partially downloaded files are not exposed. Caller headers are carried only to same-origin resources, and are removed on cross-origin redirects. The index stores neither source URLs nor headers.

This first HLS snapshot supports one master level, up to 256 variants, 10000 media segments, 1 MiB per playlist, 8 MiB of resolved resource addresses and 24 hours of declared media. Separate audio/video/subtitle renditions, encryption/DRM, live playlists, byte ranges, discontinuities, changing initialization segments and unsupported playlist extensions reject explicitly. Content is not transcoded, and the saved file must pass media-container inspection. Queue automatic preloading remains limited to complete HTTP media files. `getCapabilities().persistentHLSCache` reports implementation availability; background download continuity is not guaranteed.


## Static DASH offline cache

`prepareDASH(url, { headers?, maximumBitRate? })` saves a complete, unencrypted, single-Period static DASH presentation as a local MP4. It selects the highest supported video representation within `maximumBitRate` (bits/s), plus the highest supported audio representation when audio is declared. Omitting the limit selects the highest supported video rate. Audio is preserved; content is copied without transcoding.

```ts
const cache = await VideoPlaybackCache.open({
  identifier: "offline-dash",
  maximumBytes: 1024 * 1024 * 1024,
  maximumEntryBytes: 512 * 1024 * 1024,
})
const options = { maximumBitRate: 4_000_000 }
const saved = await cache.prepareDASH("https://example.com/media.mpd", options)
await player.open(saved, { backend: "native" })
await saved.dispose() // the player retains its own lease until stop/dispose
// Later, including offline:
const hit = await cache.resolveDASH("https://example.com/media.mpd", options)
if (hit) { await player.open(hit); await hit.dispose() }
```

`resolveDASH` never downloads. The URL, headers and bitrate option must match preparation. `getStatus().dashPreparing` counts running DASH preparations; `downloadedSegments`/`totalSegments` aggregate HLS and DASH media segments, excluding initialization files. `pendingBytes` includes staged input and output. Downloaded segment counts can be complete while MP4 preparation is still running; await the preparation Promise.

Preparation temporarily reserves **twice `maximumEntryBytes`** for the downloaded tracks and final file. Their combined input size and the final MP4 must each fit the single-entry limit; insufficient capacity rejects the request. Completed entries use the same cache capacity, eviction, restart and active-lease protection as other cached media. Cancellation/failure leaves no playable partial entry. This API does not resume an interrupted download or promise continued downloading while the App is suspended.

The initial scope supports H.264/HEVC video with optional AAC/AC3/EAC3 audio in separate fMP4 tracks, one video and at most one audio adaptation set, a zero-start Period up to 24 hours, and `SegmentTemplate` using Number/Time with fixed duration or finite contiguous zero-start `SegmentTimeline` repeats. Base URLs and template inheritance are supported. Manifests are limited to 1 MiB, 256 representations, 10,000 total media segments and 8 MiB of resolved resource addresses. Live streams, encryption/DRM, multiple Periods or same-type adaptation sets, subtitles, multiplexed tracks, SegmentList/SegmentBase, negative repeats, presentation offsets and unsupported extensions are rejected. `getCapabilities().persistentDASHCache` reports implementation availability. Queue automatic preloading continues to accept complete HTTP media files only.


## danmu_api service

Configure your own [danmu_api](https://github.com/huangxd-/danmu_api) compatible service. `baseURL` is the deployment root, including any deployment or token path prefix; the client appends `/api/v2/…`. Optional headers apply only to that service. Cross-origin and protocol-changing redirects are rejected. No public server is built in.

```ts
const service = { baseURL: "https://example.com/your-prefix" }
const matches = await DanmuAPI.match(service, "Example.S01E01.mkv")
if (matches.length) {
  const details = await DanmuAPI.getBangumi(service, matches[0].animeId)
  // Open the corresponding video first, then load its comments:
  await player.open("/path/to/movie.mkv")
  const report = await player.loadDanmakuFromAPI(service, { episodeId: matches[0].episodeId })
}
```

`DanmuAPI.search(service, keyword)` lists matching titles. `match(service, fileName)` requests filename matching, `searchEpisodes(service, { anime, episode? })` searches episodes, and `getBangumi(service, animeId)` returns title details and available episodes. Returned IDs are canonical strings; ID inputs also accept positive safe integers. Empty searches/matches return an empty array. Service and HTTP failures reject with a stable error code.

`player.loadDanmakuFromAPI(service, { episodeId }, { segmented? })` also accepts `{ url: videoPageURL }` instead of the episode ID. Default loading requests the complete episode. With `segmented: true`, segment descriptions are sent back to the same service and all bounded segments are fetched sequentially before comments appear. `DanmuAPI.getComments` takes the same arguments and returns the converted `comments` array with the report, for manual filtering or `player.loadDanmaku(batch.comments)`.

The report contains `loaded`, `skipped`, `unsupportedModes`, `segments`, and `videoDuration` (positive server duration or `null`). Duration is informational and does not change the player's media duration. Four-field service attributes and standard eight/nine-field attributes are converted to scrolling, reverse, top and bottom comments. Unsupported modes, including executable/advanced script formats, are skipped and counted; scripts are never executed. Identical overlapping comments are deduplicated. Extra gradients/likes/source-specific fields are not rendered.

Loading is atomic: a failed response preserves existing comments. A later load/injection, clear, stop, source change or controller disposal invalidates an older service load. Once loaded, normal playback, pause, seek, style, filtering and text alternatives use the existing danmaku timeline. There is no ongoing background segment fetching or automatic retry.

Limits: two active service operations, 120 seconds per operation, 1 MiB per catalog response, 8 MiB cumulative comment responses, 256 segments and 50,000 input comments; metadata and individual comments are also bounded. Oversized or malformed results reject. This supports the service contract; availability and provider coverage depend on the configured instance.
