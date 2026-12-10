/** Player-page chrome: the full-screen WebView, floating status capsules and empty state. */
import { Button, HStack, Image, ProgressView, Text, VStack, WebView, ZStack } from "scripting"
import type { BootStage } from "./usePlayerEngine"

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

export function PlayerSurface(props: {
  controller: WebViewController
  hasUrl: boolean
  loading: boolean
  bootStage: BootStage
  error: string | null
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
        <HStack spacing={8} padding={{ top: 44, trailing: 12 }}>
          <Button
            action={props.onQueue}
            buttonStyle="plain"
            accessibilityLabel="播放队列"
          >
            <HStack
              spacing={4}
              padding={{ horizontal: 10, vertical: 7 }}
              background={{ style: "rgba(28,28,34,0.86)", shape: "capsule" }}
            >
              <Image systemName="list.bullet" foregroundStyle="white" font="body" />
            </HStack>
          </Button>
          <Button
            action={props.onSettings}
            buttonStyle="plain"
            accessibilityLabel="设置"
          >
            <HStack
              spacing={4}
              padding={{ horizontal: 10, vertical: 7 }}
              background={{ style: "rgba(28,28,34,0.86)", shape: "capsule" }}
            >
              <Image systemName="gearshape.fill" foregroundStyle="white" font="body" />
            </HStack>
          </Button>
        </HStack>
      ) : null}
    </ZStack>
  )
}
