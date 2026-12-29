/**
 * iOS native player page (UIKit entry, standalone).
 *
 * Counterpart of `mac_native_player.tsx`: iPhone/iPad use `UIKit` with
 * `UIViewController` + `UIButton.on("touchUpInside")`, wrapped in a full-screen
 * `UINavigationController` via `present(nav)`. Only this entry imports UIKit.
 * Playback state and commands stay on the shared Storage channel with the main app.
 */
import {
  UIButton,
  UIButtonType,
  UIColor,
  UIControlState,
  UIFont,
  UILabel,
  UIModalPresentationStyle,
  UIModalTransitionStyle,
  UINavigationController,
  UIViewController,
  present,
} from "UIKit"
import { Script } from "scripting"
import { enqueuePendingCommand, readPlayback } from "./shared/storage"
import type { PlaybackState } from "./shared/types"

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0))
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${rest < 10 ? "0" : ""}${rest}`
}

class FoliaIOSPlayerController extends UIViewController {
  private titleLabel = new UILabel()
  private detailLabel = new UILabel()
  private progressLabel = new UILabel()
  private playButton = UIButton.buttonWithType(UIButtonType.system)
  private timer: ReturnType<typeof setInterval> | null = null
  private lastSignature = ""

  override viewDidLoad(): void {
    super.viewDidLoad()
    this.title = "Folia 播放控制"
    this.view.backgroundColor = UIColor.systemBackgroundColor
    const width = 260

    this.titleLabel.frame = { x: 24, y: 120, width, height: 28 }
    this.titleLabel.font = UIFont.boldSystemFontOfSize(18)
    this.titleLabel.textAlignment = 1 // center
    this.detailLabel.frame = { x: 24, y: 154, width, height: 20 }
    this.detailLabel.font = UIFont.systemFontOfSize(14)
    this.detailLabel.textColor = UIColor.secondaryLabelColor
    this.detailLabel.textAlignment = 1
    this.progressLabel.frame = { x: 24, y: 182, width, height: 18 }
    this.progressLabel.font = UIFont.monospacedDigitSystemFontOfSize_weight(13, 400)
    this.progressLabel.textColor = UIColor.secondaryLabelColor
    this.progressLabel.textAlignment = 1

    const makeButton = (title: string, y: number, action: () => void): UIButton => {
      const button = UIButton.buttonWithType(UIButtonType.system)
      button.frame = { x: 24, y, width, height: 50 }
      button.setTitle_forState(title, UIControlState.normal)
      button.on("touchUpInside", action)
      return button
    }
    const prevButton = makeButton("上一首", 240, () => enqueuePendingCommand("prev"))
    this.playButton = makeButton("播放", 300, () => enqueuePendingCommand("toggle"))
    const nextButton = makeButton("下一首", 360, () => enqueuePendingCommand("next"))
    const closeButton = makeButton("关闭", 440, () => this.dismiss(true))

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

  override viewWillDisappear(animated: boolean): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    super.viewWillDisappear(animated)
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
    this.titleLabel.text = state?.title || "未在播放"
    this.detailLabel.text = [state?.artist, state?.album].filter(Boolean).join(" — ") || "Folia In Scripting"
    this.playButton.setTitle_forState(state?.playing ? "暂停" : "播放", UIControlState.normal)
    this.progressLabel.text = `${formatTime(state?.position ?? 0)} / ${formatTime(state?.duration ?? 0)}`
  }
}

const nav = new UINavigationController(new FoliaIOSPlayerController())
nav.modalPresentationStyle = UIModalPresentationStyle.fullScreen
nav.modalTransitionStyle = UIModalTransitionStyle.crossDissolve
present(nav).then(() => Script.exit())
