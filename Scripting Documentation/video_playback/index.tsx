import { Button, ExternalDisplayContent, Navigation, NavigationStack, Script, ScrollView, SecureField, Text, TextField, Toggle, useEffect, useMemo, useRef, useState, VideoPlaybackPlayer, VideoPlaybackView, VStack } from "scripting"

function Example() {
  const dismiss = Navigation.useDismiss()
  const player = useMemo(() => new VideoPlaybackController(), [])
  const [videoURL, setVideoURL] = useState("")
  const [audioURL, setAudioURL] = useState("")
  const [audioOffset, setAudioOffset] = useState("0")
  const [audioAuthorization, setAudioAuthorization] = useState("")
  const [userAgent, setUserAgent] = useState("")
  const [smbUsername, setSMBUsername] = useState("")
  const [smbPassword, setSMBPassword] = useState("")
  const [smbDomain, setSMBDomain] = useState("")
  const usesSMB = /^smb:\/\//i.test(videoURL.trim())
  const [preferredSeconds, setPreferredSeconds] = useState("3")
  const [maximumSeconds, setMaximumSeconds] = useState("30")
  const [fastStart, setFastStart] = useState(false)
  const [nativeLiveHistory, setNativeLiveHistory] = useState(false)
  const [external, setExternal] = useState(false)
  const [externalState, setExternalState] = useState<"waiting" | "presenting" | "suspended" | "disposed">("waiting")
  const [cacheID, setCacheID] = useState("")
  const [cacheMiB, setCacheMiB] = useState("256")
  const playingCacheID = useRef<string | null>(null)
  const [embyAuthorization, setEmbyAuthorization] = useState("")
  const [embyToken, setEmbyToken] = useState("")
  const [message, setMessage] = useState("Enter a video URL or choose a local media file.")
  const [loopStart, setLoopStart] = useState<number | null>(null)
  const [speechTargetLanguage, setSpeechTargetLanguage] = useState("")
  const [isLive, setIsLive] = useState(false)
  const [disc, setDisc] = useState<{ source: string; bluRay?: VideoPlaybackInfo["bluRay"]; dvd?: VideoPlaybackInfo["dvd"] } | null>(null)
  const [clipBackend, setClipBackend] = useState<"system" | "native" | "remux" | null>(null)
  const [clipStart, setClipStart] = useState("0")
  const [clipEnd, setClipEnd] = useState("2")
  const [recording, setRecording] = useState<VideoPlaybackClipRecordingState>("idle")
  const alive = useRef(true)
  const report = (value: string) => { if(alive.current) setMessage(value) }
  const [readDetail, setReadDetail] = useState("")
  useEffect(() => player.on("error", ({ readError }) => {
    if (!alive.current || !readError) return
    setReadDetail([readError.stage, `FFmpeg ${readError.ffmpegCode}`,
      readError.httpStatus === undefined ? undefined : `HTTP ${readError.httpStatus}`,
      readError.byteOffset === undefined ? undefined : `byte ${readError.byteOffset}`,
      readError.line].filter(Boolean).join(" · "))
  }), [player])
  useEffect(() => player.on("clipRecording", ({ state }) => {
    if (alive.current) setRecording(state)
  }), [player])
  useEffect(() => player.on("overlayError", ({ message, slot }) => {
    if (slot === "secondary") report(message)
  }), [player])
  const [busy, setBusy] = useState(false)
  function savePosition() {
    const id = playingCacheID.current
    if (id && Number.isFinite(player.position)) Storage.set(`video-playback-position.${id}`, player.position)
  }
  useEffect(() => () => { alive.current=false; savePosition(); void player.dispose() }, [player])
  async function openMedia(url?: string, options?: VideoPlaybackOpenOptions, id?: string, pickDiscFolder = false) {
    const preferredForwardBufferDuration = Number(preferredSeconds)
    const maxBufferDuration = Number(maximumSeconds)
    if (!Number.isFinite(preferredForwardBufferDuration) || !Number.isFinite(maxBufferDuration) ||
        preferredForwardBufferDuration <= 0 || preferredForwardBufferDuration > maxBufferDuration) {
      report("Enter positive buffer durations. The playback reserve must fit within the read-ahead limit.")
      return
    }
    setBusy(true)
    try {
      let source = url
      if (pickDiscFolder) {
        source = await DocumentPicker.pickDirectory() ?? undefined
      } else if (source === undefined) {
        const files = await DocumentPicker.pickFiles({ types: ["public.data"], allowsMultipleSelection: false })
        source = files[0]
      }
      if (!source || !alive.current) return
      setReadDetail("")
      report("Opening media…")
      setIsLive(false)
      setClipBackend(null)
      setDisc(null)
      savePosition()
      playingCacheID.current = null
      await SharedAudioSession.setCategory("playback", ["mixWithOthers"])
      await SharedAudioSession.setActive(true)
      const startTime = id ? (Storage.get<number>(`video-playback-position.${id}`) ?? 0) : 0
      const info = await player.open(source, {
        ...options,
        startTime,
        buffering: { preferredForwardBufferDuration, maxBufferDuration, fastStart },
      })
      setLoopStart(null)
      setIsLive(player.liveSeekableRanges !== null)
      if (info.bluRay || info.dvd) setDisc({ source, bluRay: info.bluRay, dvd: info.dvd })
      if (!pickDiscFolder && url === undefined && options?.backend === info.backend &&
          (info.backend === "system" || info.backend === "native" || info.backend === "remux")) {
        setClipBackend(info.backend)
      }
      playingCacheID.current = id ?? null
      report(`Backend: ${info.backend}`)
      await player.play()
    } catch (error) { report(String(error)) }
    finally { if(alive.current) setBusy(false) }
  }
  async function pasteRequest() {
    setBusy(true)
    try {
      const request = (await Pasteboard.getString())?.trim() ?? ""
      if (!alive.current) return
      const target = /^GET[ \t]+(\S+)[ \t]+HTTP\/\d+(?:\.\d+)?[ \t]*\r?$/im.exec(request)?.[1]
      const host = /^Host:[ \t]*([^\s/?#@]+)[ \t]*\r?$/im.exec(request)?.[1]
      const agent = /^User-Agent:[ \t]*([^\r\n]+)$/im.exec(request)?.[1].trim()
      const authorization = /^X-Emby-Authorization:[ \t]*([^\r\n]+)$/im.exec(request)?.[1].trim()
      const token = /^X-Emby-Token:[ \t]*([^\r\n]+)$/im.exec(request)?.[1].trim()
      const source = target?.startsWith("/") && host
        ? `${host.endsWith(":80") ? "http" : "https"}://${host}${target}`
        : target
      if (!source || !/^https?:\/\/[^/?#\s]+/i.test(source)) {
        report("Copy a GET request with a full video URL or a Host header.")
        return
      }
      setVideoURL(source)
      setUserAgent(agent ?? "")
      setEmbyAuthorization(authorization ?? "")
      setEmbyToken(token ?? "")
      report("Request imported. Review the fields, then tap Play URL.")
    } catch (error) { report(String(error)) }
    finally { if (alive.current) setBusy(false) }
  }
  async function playURL() {
    const source = videoURL.trim()
    const isNFS = /^nfs:\/\//i.test(source)
    if (!/^(?:https?|nfs|smb):\/\/[^/?#\s]+/i.test(source)) {
      report("Enter an HTTP, HTTPS, NFS, or SMB video URL.")
      return
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of [
      ["User-Agent", userAgent],
      ["X-Emby-Authorization", embyAuthorization],
      ["X-Emby-Token", embyToken],
    ]) {
      const trimmed = value.trim()
      if (trimmed) headers[name] = trimmed
    }
    const id = cacheID.trim()
    const externalSource = audioURL.trim()
    if (nativeLiveHistory) {
      if (isNFS || usesSMB || id || externalSource) {
        report("Use an HTTP(S) HLS live URL and clear the cache ID and separate audio URL for native live rewind.")
        return
      }
      return openMedia(source, { backend: "native", headers, liveHistoryBytes: 128 * 1024 * 1024 })
    }
    if (isNFS || usesSMB) {
      if (id || externalSource || Object.keys(headers).length) {
        report("Clear the request headers, separate audio URL, and cache ID to play a shared file.")
        return
      }
      if (usesSMB) {
        return openMedia(source, { smbCredentials: { username: smbUsername, password: smbPassword, domain: smbDomain } })
      }
      return openMedia(source)
    }
    if (externalSource) {
      const offset = Number(audioOffset)
      if (!/^https?:\/\/[^/?#\s]+/i.test(externalSource) || !Number.isFinite(offset) || Math.abs(offset) > 1e9) {
        report("Enter a valid HTTP or HTTPS audio URL and an offset in seconds.")
        return
      }
      if (id) {
        report("Clear the cache ID to play separate audio and video URLs.")
        return
      }
      const authorization = audioAuthorization.trim()
      return openMedia(source, {
        headers,
        externalAudio: { source: externalSource, offset, ...(authorization ? { headers: { Authorization: authorization } } : {}) },
      })
    }
    const maxBytes = Number(cacheMiB) * 1024 * 1024
    if (id && (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0)) {
      report("Use a cache ID of up to 64 letters, digits, hyphens or underscores and a positive MiB limit.")
      return
    }
    let resumeCache: VideoPlaybackResumeCacheOptions | undefined
    if (id) {
      const directory = `${FileManager.documentsDirectory}/VideoPlaybackResumeDemo/${id}`
      setBusy(true)
      try {
        if (!(await FileManager.exists(directory))) await FileManager.createDirectory(directory, true)
        if (!alive.current) return
        resumeCache = { directory, maxBytes }
      } catch (error) { report(String(error)); return }
      finally { if(alive.current) setBusy(false) }
    }
    return openMedia(source, {
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(resumeCache ? { resumeCache } : {}),
    }, id || undefined)
  }
  async function subtitles(slot: VideoPlaybackSubtitleSlot) {
    try {
      const files = await DocumentPicker.pickFiles({ types: ["public.data"], allowsMultipleSelection: false })
      if (files.length && alive.current) await player.loadSubtitleFile(files[0], undefined, slot)
    } catch (error) { report(String(error)) }
  }
  async function adjustPicture(options: Parameters<VideoPlaybackController["setVideoAdjustments"]>[0]) {
    setBusy(true)
    try {
      await player.setVideoAdjustments(options)
      report(Object.keys(options).length ? "Applied the picture adjustments." : "Restored the original picture.")
    } catch (error) { report(String(error)) }
    finally { if (alive.current) setBusy(false) }
  }
  return <NavigationStack><ScrollView><VStack spacing={12} padding navigationTitle="Video Playback">
    <VideoPlaybackPlayer controller={player} title="Video Playback" frame={{height:260}} onError={error=>report(String(error))} />
    <Toggle title="Play on a connected display" value={external} onChanged={value => { setExternalState("waiting"); setExternal(value) }} />
    {external ? <VStack>
      <ExternalDisplayContent onStateChanged={setExternalState} onError={error => { setExternal(false); report(error) }}>
        <VideoPlaybackView controller={player} frame={{maxWidth:"infinity", maxHeight:"infinity"}} />
      </ExternalDisplayContent>
      <Text>{externalState === "presenting" ? "External display connected" : "Waiting for an external display"}</Text>
    </VStack> : null}
    <Text>{message}</Text>
    {readDetail ? <Text>{readDetail}</Text> : null}
    <TextField
      title="Video URL"
      prompt="https://example.com/video.mp4"
      value={videoURL}
      onChanged={setVideoURL}
      keyboardType="URL"
      textInputAutocapitalization="never"
      autocorrectionDisabled
      disabled={busy}
    />
    {usesSMB ? <VStack spacing={8}>
      <TextField title="SMB username" value={smbUsername} onChanged={setSMBUsername} textInputAutocapitalization="never" autocorrectionDisabled disabled={busy} />
      <SecureField title="SMB password" value={smbPassword} onChanged={setSMBPassword} disabled={busy} />
      <TextField title="SMB domain or workgroup (optional)" value={smbDomain} onChanged={setSMBDomain} textInputAutocapitalization="never" autocorrectionDisabled disabled={busy} />
    </VStack> : null}
    <TextField title="Separate audio URL (optional)" value={audioURL} onChanged={setAudioURL} keyboardType="URL" textInputAutocapitalization="never" autocorrectionDisabled disabled={busy} />
    {audioURL.trim() ? <TextField title="Audio offset in seconds (negative starts audio earlier)" value={audioOffset} onChanged={setAudioOffset} disabled={busy} /> : null}
    {audioURL.trim() ? <SecureField title="Audio Authorization" prompt="Optional, include the authorization scheme" value={audioAuthorization} onChanged={setAudioAuthorization} disabled={busy} /> : null}
    <TextField title="Playback reserve (seconds)" value={preferredSeconds} onChanged={setPreferredSeconds} keyboardType="decimalPad" disabled={busy} />
    <TextField title="Read-ahead limit (seconds)" value={maximumSeconds} onChanged={setMaximumSeconds} keyboardType="decimalPad" disabled={busy} />
    <Toggle title="Start and seek sooner" value={fastStart} onChanged={setFastStart} disabled={busy} />
    <TextField title="Resume cache ID (optional)" prompt="Use one ID per media source" value={cacheID} onChanged={setCacheID} textInputAutocapitalization="never" autocorrectionDisabled disabled={busy} />
    <TextField title="Resume cache limit (MiB)" value={cacheMiB} onChanged={setCacheMiB} keyboardType="numberPad" disabled={busy || !cacheID.trim()} />
    <TextField
      title="User-Agent"
      prompt="Optional"
      value={userAgent}
      onChanged={setUserAgent}
      textInputAutocapitalization="never"
      autocorrectionDisabled
      disabled={busy}
    />
    <TextField
      title="X-Emby-Authorization"
      prompt="Optional"
      value={embyAuthorization}
      onChanged={setEmbyAuthorization}
      textInputAutocapitalization="never"
      autocorrectionDisabled
      disabled={busy}
    />
    <TextField
      title="X-Emby-Token"
      prompt="Optional"
      value={embyToken}
      onChanged={setEmbyToken}
      textInputAutocapitalization="never"
      autocorrectionDisabled
      disabled={busy}
    />
    <Button title="Paste HTTP Request" disabled={busy} action={pasteRequest} />
    <Toggle title="Native HLS live rewind" value={nativeLiveHistory} onChanged={setNativeLiveHistory} disabled={busy} />
    <Button title="Play URL" disabled={busy || !videoURL.trim()} action={playURL} />
    {isLive ? <Button title="Go Live" disabled={busy} action={async () => {
      try {
        const ranges = player.liveSeekableRanges
        const seconds = await player.seekToLive()
        report(`Live position ${seconds.toFixed(1)}s${ranges?.length ? ` · earliest available ${ranges[0].startTime.toFixed(1)}s` : ""}`)
      } catch (error) { report(String(error)) }
    }} /> : null}
    <Button title="Stop and save position" disabled={busy || !playingCacheID.current} action={async () => {
      setBusy(true)
      try {
        savePosition()
        playingCacheID.current = null
        await player.stop()
        setDisc(null)
        setIsLive(false)
        setClipBackend(null)
        report("Position saved. Play URL again with the same cache ID to resume.")
      } catch (error) { report(String(error)) }
      finally { if (alive.current) setBusy(false) }
    }} />
    <Button title="Check resume cache" disabled={busy || !playingCacheID.current} action={async () => {
      try {
        const status = await player.getResumeCacheStatus()
        if (status) report(`Resume cache: ${status.state} · ${status.hitBytes} bytes from disk · ${status.networkBytes} bytes from network`)
      } catch (error) { report(String(error)) }
    }} />
    <Button title="Clear this demo's resume cache" disabled={busy || !/^[a-zA-Z0-9_-]{1,64}$/.test(cacheID.trim())} action={async () => {
      const id = cacheID.trim()
      const directory = `${FileManager.documentsDirectory}/VideoPlaybackResumeDemo/${id}`
      setBusy(true)
      try {
        savePosition()
        playingCacheID.current = null
        await player.stop()
        setDisc(null)
        if (await FileManager.exists(directory)) await FileManager.remove(directory)
        report("Download cache cleared. The saved position is still available.")
        setIsLive(false)
        setClipBackend(null)
      } catch (error) { report(String(error)) }
      finally { if (alive.current) setBusy(false) }
    }} />
    <Button title="Choose media" disabled={busy} action={() => openMedia()} />
    <Button title="Open local video with MetalFX upscaling" disabled={busy}
      action={() => openMedia(undefined, { backend: "native", upscaling: "metalFX" })} />
    <Button title="Choose BDMV or VIDEO_TS folder" disabled={busy} action={() => openMedia(undefined, { backend: "native" }, undefined, true)} />
    {disc?.bluRay && disc.bluRay.titles.length > 1 ? <VStack spacing={6}>
      {disc.bluRay.titles.map(title => <Button key={title.playlist}
        title={`Title ${title.playlist} · ${Math.round(title.duration)}s${title.playlist === disc.bluRay?.playlist ? " · Selected" : ""}`}
        disabled={busy || title.playlist === disc.bluRay?.playlist}
        action={() => openMedia(disc.source, { backend: "native", bluRayPlaylist: title.playlist })} />)}
    </VStack> : null}
    {disc?.dvd && disc.dvd.titleCount > 1 ? <VStack spacing={6}>
      {Array.from({ length: disc.dvd.titleCount }, (_, index) => index + 1).map(title =>
        <Button key={title} title={`DVD Title ${title}${title === disc.dvd?.title ? " · Selected" : ""}`}
          disabled={busy || title === disc.dvd?.title}
          action={() => openMedia(disc.source, { backend: "native", dvdTitle: title })} />)}
    </VStack> : null}
    <Button title="Open local video for clip export" disabled={busy} action={() => openMedia(undefined, { backend: "system" })} />
    <Button title="Open local SDR video for native adjustments" disabled={busy}
      action={() => openMedia(undefined, { backend: "native", decoder: "software" })} />
    <Button title="Open local BT.709 video with hardware decoding" disabled={busy}
      action={() => openMedia(undefined, { backend: "native", decoder: "hardware" })} />
    {clipBackend === "system" || clipBackend === "native" ? <VStack spacing={6}>
      <Button title="Try SDR picture adjustments" disabled={busy}
        action={() => adjustPicture({ saturation: 0.6, brightness: 0.12, contrast: 1.15 })} />
      <Button title="Restore original picture" disabled={busy} action={() => adjustPicture({})} />
    </VStack> : null}
    <Button title="Open local video for native recording" disabled={busy} action={() => openMedia(undefined, { backend: "native" })} />
    <Button title="Open local video with remux" disabled={busy} action={() => openMedia(undefined, { backend: "remux" })} />
    {clipBackend ? <VStack spacing={8}>
      {recording === "idle" ? <Button title="Start clip recording" disabled={busy} action={async () => {
        try { await player.startClipRecording() }
        catch (error) { report(String(error)) }
      }} /> : <VStack spacing={8}>
        <Text>{recording === "recording" ? "Recording playback" : recording === "saving" ? "Saving recording…" : "Recorded section ready to save"}</Text>
        <Button title="Save recording to Documents" disabled={busy || recording === "saving"} action={async () => {
          try {
            const filePath = `${FileManager.documentsDirectory}/VideoPlaybackRecording-${Date.now()}.mp4`
            const saved = await player.finishClipRecording(filePath)
            report(`Saved: ${saved}`)
          } catch (error) { report(String(error)) }
        }} />
        <Button title="Cancel clip recording" action={() => player.cancelClipRecording()} />
      </VStack>}
      <VStack spacing={8}>
        <TextField title="Clip start in seconds" value={clipStart} onChanged={setClipStart} keyboardType="decimalPad" disabled={busy} />
        <TextField title="Clip end in seconds" value={clipEnd} onChanged={setClipEnd} keyboardType="decimalPad" disabled={busy} />
        <Button title="Save MP4 clip to Documents" disabled={busy} action={async () => {
          setBusy(true)
          try {
            const filePath = `${FileManager.documentsDirectory}/VideoPlaybackClip-${Date.now()}.mp4`
            const saved = await player.exportClip({ filePath, startTime: Number(clipStart), endTime: Number(clipEnd) })
            report(`Saved: ${saved}`)
          } catch (error) { report(String(error)) }
          finally { if (alive.current) setBusy(false) }
        }} />
      </VStack>
    </VStack> : null}
    <Button title="Mark loop start (A)" disabled={busy} action={() => {
      if (player.duration == null) { report("Open a local video first."); return }
      setLoopStart(player.position)
      report(`Loop start at ${player.position.toFixed(2)} seconds. Move to B, then start the loop.`)
    }} />
    <Button title="Mark loop end (B) and repeat" disabled={busy || loopStart == null} action={async () => {
      if (loopStart == null) return
      try {
        await player.setLoopRange({ startTime: loopStart, endTime: player.position })
        report("Loop enabled. Use the player to pause or resume.")
      } catch (error) { report(String(error)) }
    }} />
    <Button title="Clear loop and continue" disabled={busy} action={async () => {
      try {
        await player.setLoopRange(null)
        setLoopStart(null)
        report("Loop cleared.")
      } catch (error) { report(String(error)) }
    }} />
    <Button title="Load primary subtitles" disabled={busy} action={() => subtitles("primary")} />
    <Button title="Load secondary subtitles" disabled={busy} action={() => subtitles("secondary")} />
    <TextField title="Speech subtitle translation language (optional)" prompt="For example, zh-Hans" value={speechTargetLanguage} onChanged={setSpeechTargetLanguage} textInputAutocapitalization="never" autocorrectionDisabled disabled={busy} />
    <Button title="Play local video with English speech subtitles" disabled={busy} action={async () => {
      setBusy(true)
      try {
        savePosition()
        playingCacheID.current = null
        await player.stop()
        report("Preparing on-device speech subtitles…")
        const targetLanguage = speechTargetLanguage.trim()
        await player.setSpeechSubtitles({ language: "en-US", downloadIfNeeded: true, ...(targetLanguage ? { targetLanguage } : {}) })
        await openMedia(undefined, { backend: "native" })
      } catch (error) { report(String(error)) }
      finally { if (alive.current) setBusy(false) }
    }} />
    <Button title="Turn off speech subtitles" disabled={busy} action={async () => {
      try {
        await player.setSpeechSubtitles(null)
        report("Speech subtitles turned off.")
      } catch (error) { report(String(error)) }
    }} />
    <Button title="Try offline English to Chinese subtitles" disabled={busy} action={async () => {
      if (player.duration == null || player.duration < 4) {
        report("Open a video at least four seconds long.")
        return
      }
      setBusy(true)
      try {
        await player.loadSubtitles(
          "1\n00:00:00,200 --> 00:00:02,000\nThe door is open.\n\n" +
          "2\n00:00:02,000 --> 00:00:04,000\nPlease close the window.\n",
          "srt",
        )
        const count = await player.translatePrimarySubtitles({ source: "en", target: "zh-Hans" })
        player.secondarySubtitlesEnabled = true
        await player.seek(0)
        await player.play()
        report(`Translated ${count} cues. The translation appears above the original subtitles.`)
      } catch (error) { report(String(error)) }
      finally { if (alive.current) setBusy(false) }
    }} />
    <Button title="Translate selected English subtitles" disabled={busy || player.duration == null} action={async () => {
      setBusy(true)
      try {
        const count = await player.translatePrimarySubtitles({ source: "en", target: "zh-Hans" })
        player.secondarySubtitlesEnabled = true
        report(`Translated ${count} cues. The translation appears above the original subtitles.`)
      } catch (error) { report(String(error)) }
      finally { if (alive.current) setBusy(false) }
    }} />
    <Button title="Try word-by-word subtitles" disabled={busy} action={async () => {
      if (["idle", "loading", "ended", "failed", "disposed"].includes(player.state)) {
        report("Open a video before trying timed subtitles.")
        return
      }
      try {
        const start = player.position
        const words = ["Follow", " each", " word."].map((text, index) => ({
          text, startTime: start + index, endTime: start + index + 1,
        }))
        await player.loadWordSubtitles([{ words }], "secondary")
        player.secondarySubtitlesEnabled = true
        report("Word-by-word subtitles added at the current playback position.")
      } catch (error) { report(String(error)) }
    }} />
    <Button title="Add danmaku" action={async()=>{
      try { await player.injectDanmaku([{time:player.position+1,text:"Hello",mode:"scroll"}]) }
      catch(error) { report(String(error)) }
    }} />
    <Button title="Done" action={async()=>{savePosition();playingCacheID.current=null;await player.dispose();dismiss()}} />
  </VStack></ScrollView></NavigationStack>
}
async function run() {
  await Navigation.present(<Example />)
  Script.exit()
}
run()
