/**
 * macOS native player window (AppKit entry, standalone).
 *
 * Per Scripting 3.2.3 "使用 UIKit 和 AppKit 展示原生页面": Mac uses `AppKit` with
 * `NSViewController` + `NSButton.on("action")`, and `present(page, { title, width, height })`
 * supplies the window options. Only this Mac entry imports AppKit; the iOS counterpart
 * `ios_native_player.tsx` imports UIKit instead. Both communicate with the Folia main app
 * through shared Storage (`folia.playback` snapshot + `enqueuePendingCommand`).
 */
import { NSButton, NSViewController, NSTextField, dismiss, present } from "AppKit"
import { Script } from "scripting"
import { enqueuePendingCommand, readPlayback } from "./shared/storage"
import type { PlaybackState } from "./shared/types"

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0))
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${rest < 10 ? "0" : ""}${rest}`
}

class FoliaMacPlayerController extends NSViewController {
  private titleLabel = NSTextField.labelWithString("未在播放")
  private detailLabel = NSTextField.labelWithString("Folia In Scripting")
  private playButton = new NSButton()
  private progressLabel = NSTextField.labelWithString("0:00 / 0:00")
  private timer: ReturnType<typeof setInterval> | null = null
  private lastSignature = ""

  override viewDidLoad(): void {
    super.viewDidLoad()
    this.titleLabel.frame = { x: 20, y: 118, width: 380, height: 24 }
    this.titleLabel.bordered = false
    this.titleLabel.editable = false
    this.detailLabel.frame = { x: 20, y: 92, width: 380, height: 20 }
    this.detailLabel.bordered = false
    this.detailLabel.editable = false
    this.progressLabel.frame = { x: 20, y: 64, width: 380, height: 18 }
    this.progressLabel.bordered = false
    this.progressLabel.editable = false

    const makeButton = (title: string, x: number, action: () => void): NSButton => {
      const button = new NSButton()
      button.frame = { x, y: 18, width: 88, height: 32 }
      button.title = title
      button.bordered = true
      button.on("action", action)
      return button
    }
    const prevButton = makeButton("上一首", 20, () => enqueuePendingCommand("prev"))
    this.playButton = makeButton("播放", 126, () => enqueuePendingCommand("toggle"))
    const nextButton = makeButton("下一首", 232, () => enqueuePendingCommand("next"))
    const closeButton = makeButton("关闭", 338, () => dismiss(this))

    for (const view of [
      this.titleLabel,
      this.detailLabel,
      this.progressLabel,
      prevButton,
      this.playButton,
      nextButton,
      closeButton,
    ]) {
      this.view.addSubview(view)
    }
    this.refresh()
    this.timer = setInterval(() => this.refresh(), 1000)
  }

  override viewWillDisappear(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    super.viewWillDisappear()
  }

  private refresh(): void {
    const state: PlaybackState | null = readPlayback()
    const signature = [
      state?.title ?? "",
      state?.artist ?? "",
      state?.album ?? "",
      state?.playing ? "1" : "0",
      Math.floor((state?.position ?? 0) / 5),
    ].join("|")
    if (signature === this.lastSignature) return
    this.lastSignature = signature
    this.titleLabel.stringValue = state?.title || "未在播放"
    this.detailLabel.stringValue = [state?.artist, state?.album].filter(Boolean).join(" — ") || "Folia In Scripting"
    this.playButton.title = state?.playing ? "暂停" : "播放"
    this.progressLabel.stringValue = `${formatTime(state?.position ?? 0)} / ${formatTime(state?.duration ?? 0)}`
  }
}

const page = new FoliaMacPlayerController()
present(page, { title: "Folia 播放控制", width: 440, height: 180 })
  .then(() => Script.exit())
  .catch((error: unknown) => {
    console.log("[Folia] Mac native player failed", String(error))
    Script.exit()
  })
