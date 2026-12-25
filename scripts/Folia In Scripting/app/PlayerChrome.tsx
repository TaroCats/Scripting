/** Player-page chrome: the full-screen WebView, floating status capsules and empty state. */
import { Button, HStack, Image, ProgressView, Text, Toolbar, ToolbarItem, VStack, WebView, ZStack } from "scripting"
import type { BootStage } from "./usePlayerEngine"
import { NativeControls } from "./NativeControls"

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
    // so the page runs under the notch and down to the last pixel.
    <ZStack
      alignment="topTrailing"
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background="#09090b"
      ignoresSafeArea
      preferredColorScheme="dark"
      // Attach the toolbar directly on this root view. Passing it as a prop through the
      // PlayerSurface custom component applies it to the wrapper too, duplicating every item.
      toolbar={
        <Toolbar>
          <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
            <Button action={props.onQueue} accessibilityLabel="播放队列">
              <Image systemName="list.bullet" foregroundStyle="white" />
            </Button>
          </ToolbarItem>
          <ToolbarItem placement="topBarTrailing" axisBehavior="verticalPreferred">
            <Button action={props.onSettings} accessibilityLabel="设置">
              <Image systemName="gearshape" foregroundStyle="white" />
            </Button>
          </ToolbarItem>
        </Toolbar>
      }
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
