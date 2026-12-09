/** Player-page chrome: the full-screen WebView, floating status capsules and empty state. */
import { Button, HStack, Image, ProgressView, Text, VStack, WebView, ZStack } from "scripting"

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
  error: string | null
  onBoot: () => void
  onSettings: () => void
  onRetry: () => void
}) {
  return (
    // Fill the whole screen: the ZStack (and the WebView inside) opt out of the safe area,
    // so the page runs under the notch and down to the last pixel. The toolbar floats above
    // it instead of reserving a strip.
    <ZStack
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background="#09090b"
      ignoresSafeArea
      navigationBarTitleDisplayMode="inline"
      toolbarBackgroundVisibility="hidden"
      toolbar={{
        topBarTrailing: (
          <Button action={props.onSettings} buttonStyle="plain" accessibilityLabel="设置">
            <Image systemName="gearshape.fill" font="body" />
          </Button>
        ),
      }}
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
              {props.loading ? (
                <HStack
                  spacing={7}
                  padding={{ horizontal: 12, vertical: 7 }}
                  background={{ style: "rgba(28,28,34,0.86)", shape: "capsule" }}
                >
                  <ProgressView progressViewStyle="circular" controlSize="small" tint="white" />
                  <Text font="caption2" foregroundStyle="white">
                    正在加载…
                  </Text>
                </HStack>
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
    </ZStack>
  )
}
