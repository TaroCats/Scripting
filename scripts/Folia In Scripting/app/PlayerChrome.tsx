/** Player-page chrome: the full-screen WebView, floating status capsules and empty state. */
import { Button, Circle, Device, HStack, Image, ProgressView, Text, VStack, WebView, ZStack } from "scripting"
import type { DeviceHingeContext } from "../shared/types"
import type { BootStage } from "./usePlayerEngine"
import { NativeControls } from "./NativeControls"

/**
 * Top-right chrome offset. The page's in-page back button (`.lattice-back`) sits at
 * top 14 / leading 16; these two floating buttons mirror it on the trailing side.
 * On the foldable iPhone ("DUO", hardwareModel iPhone19,4) an unfolded screen shifts
 * the page, so the buttons need a larger trailing inset — but when the hinge is closed
 * the device is a plain phone again and the inset falls back to 14 (see PlayerSurface).
 */
const IS_DUO = Device.hardwareModel === "iPhone19,4"

const CHROME_TOP = 28
const CHROME_DUO_TRAILING = 80
const CHROME_NOR_TRAILING = 14

/** Ordered, human-readable startup phases shown while the local page comes up. */
const BOOT_PHASES: { key: BootStage; label: string }[] = [
  { key: "server", label: "启动本地服务" },
  { key: "bridges", label: "准备播放器" },
  { key: "session", label: "连接播放控制" },
  { key: "page", label: "加载界面" },
  { key: "ready", label: "就绪" },
]

/** Covers the WebView with a phased progress screen during the first boot. */
function BootProgressView(props: { stage: BootStage }) {
  const currentIndex = BOOT_PHASES.findIndex((phase) => phase.key === props.stage)
  const safeIndex = currentIndex < 0 ? 0 : currentIndex
  return (
    <VStack
      spacing={18}
      padding={{ horizontal: 36 }}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}
      background="#09090b"
      ignoresSafeArea
    >
      <Image systemName="music.note.list" foregroundStyle="white" font="largeTitle" />
      <Text font="headline" fontWeight="semibold" foregroundStyle="white">
        Folia
      </Text>
      <ProgressView value={safeIndex} total={BOOT_PHASES.length - 1} progressViewStyle="linear" tint="#1F5BC6" />
      <VStack spacing={6}>
        {BOOT_PHASES.map((phase, index) => {
          if (index > safeIndex) return null
          const done = index < safeIndex
          return (
            <HStack key={phase.key} spacing={8}>
              <Image
                systemName={done ? "checkmark.circle.fill" : "circle.fill"}
                foregroundStyle={done ? "systemGreen" : "systemBlue"}
                font="caption"
              />
              <Text font="subheadline" foregroundStyle={done ? "secondaryLabel" : "white"}>
                {phase.label}
              </Text>
            </HStack>
          )
        })}
      </VStack>
    </VStack>
  )
}

export function NotConfiguredView(props: { onSettings: () => void }) {
  return (
    <VStack
      spacing={14}
      padding={{ horizontal: 32 }}
      frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}
      background="#09090b"
      ignoresSafeArea
    >
      <Image systemName="music.note.list" foregroundStyle="secondaryLabel" font="largeTitle" />
      <Text font="headline" fontWeight="semibold" multilineTextAlignment="center">
        还没有配置网页地址
      </Text>
      <Text font="footnote" foregroundStyle="secondaryLabel" multilineTextAlignment="center" lineLimit={3}>
        先在「设置」里填写已部署的 Folia 网页地址，回到这里就能加载播放器。
      </Text>
      <Button title="去设置" action={props.onSettings} buttonStyle="borderedProminent" />
    </VStack>
  )
}

/**
 * Round floating chrome button styled after Folia's in-page back button
 * (`.lattice-back`): 40px circle, white-8% fill over a blurred (ultraThinMaterial)
 * background, soft shadow, 20px linear glyph. Both chrome buttons share the exact
 * same frame so they stay pixel-aligned on one horizontal line.
 */
function FloatingChromeButton(props: {
  systemName: string
  label: string
  action: () => void
}) {
  return (
    <Button action={props.action} buttonStyle="plain" accessibilityLabel={props.label}>
      <ZStack frame={{ width: 40, height: 40 }} shadow={{ color: "rgba(0,0,0,0.24)", radius: 12, y: 3 }}>
        <Circle fill="ultraThinMaterial" />
        <ZStack
          frame={{ width: 40, height: 40 }}
          background={{ style: "rgba(255,255,255,0.08)", shape: "circle" }}
        >
          <Image systemName={props.systemName} foregroundStyle="white" font="title3" />
        </ZStack>
      </ZStack>
    </Button>
  )
}

export function PlayerSurface(props: {
  controller: WebViewController
  hasUrl: boolean
  loading: boolean
  bootStage: BootStage
  error: string | null
  hingeStatus: DeviceHingeContext["status"]
  onBoot: () => void
  onSettings: () => void
  onQueue: () => void
  onRetry: () => void
}) {
  return (
    // Fill the whole screen: the ZStack (and the WebView inside) opt out of the safe area,
    // so the page runs under the notch and down to the last pixel. The native navigation bar
    // is hidden entirely — even with a hidden background its hit-test strip covers the top
    // of the page and swallows taps on Folia's own back button (top-left, ~14px). Settings
    // therefore floats as a plain button at the top-right, clear of the back area.
    <ZStack
      alignment="topTrailing"
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background="#09090b"
      ignoresSafeArea
    >
      {props.hasUrl ? (
        <WebView
          controller={props.controller}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          preferredColorScheme="dark"
          onAppear={() => void props.onBoot()}
          overlay={
            <ZStack
              ignoresSafeArea
              frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
              // Never intercept taps meant for the page below.
              allowsHitTesting={props.error != null}
            >
              {props.loading && props.error == null ? (
                <BootProgressView stage={props.bootStage} />
              ) : null}
              {props.error != null ? (
                <HStack
                  spacing={8}
                  padding={{ horizontal: 12, vertical: 8 }}
                  background={{ style: "rgba(28,28,34,0.92)", shape: "capsule" }}
                >
                  <Image systemName="exclamationmark.triangle.fill" foregroundStyle="systemOrange" font="caption" />
                  <Text font="caption2" foregroundStyle="white" lineLimit={2} frame={{ maxWidth: 220 }}>
                    {props.error}
                  </Text>
                  <Button title="重试" action={props.onRetry} buttonStyle="borderless" controlSize="small" />
                </HStack>
              ) : null}
            </ZStack>
          }
        />
      ) : (
        <NotConfiguredView onSettings={props.onSettings} />
      )}
      {props.hasUrl ? (
        // Floating queue + gear at the top-right. Only the buttons themselves are hittable,
        // so the page's own top-left back button stays tappable. Safe-area padding clears the notch.
        // Both buttons use the same 40px frame so they sit on one horizontal line.
        <HStack
          spacing={10}
          padding={{
            top: CHROME_TOP,
            // A folded DUO is a plain phone (14); only an unfolded hinge needs the 80px shift.
            trailing: props.hingeStatus === "closed" && IS_DUO ? CHROME_DUO_TRAILING : CHROME_NOR_TRAILING,
          }}
        >
          <FloatingChromeButton
            systemName="list.bullet"
            label="播放队列"
            action={props.onQueue}
          />
          <FloatingChromeButton
            systemName="gearshape"
            label="设置"
            action={props.onSettings}
          />
        </HStack>
      ) : null}
      {props.hasUrl ? (
        // Native music control bar. It floats at the bottom over the WebView, replacing Folia's
        // in-page capsule. Reads/writes the app-owned player directly (see NativeControls).
        // bottom-8 (32px) matches the Web capsule's shared distance from the screen edge; the
        // 28px inset belongs to the Lattice dock buttons, not to the player capsule.
        <VStack
          frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottom" }}
          padding={{ bottom: 32 }}
          allowsHitTesting={true}
        >
          <NativeControls />
        </VStack>
      ) : null}
    </ZStack>
  )
}
