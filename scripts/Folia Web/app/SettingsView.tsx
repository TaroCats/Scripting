/** Settings sheet: URL, runtime toggles, upstream link and manual transport controls. */
import {
  Button,
  Form,
  HStack,
  Image,
  NavigationStack,
  Section,
  Text,
  TextField,
  Toggle,
  VStack,
} from "scripting"
import { formatTime } from "../shared/storage"
import type { DeviceHingeContext, PlaybackState, Settings, TransportAction } from "../shared/types"

export type SettingsViewProps = {
  settings: Settings
  now: PlaybackState | null
  draftUrl: string
  confirmClose: boolean
  hingeStatus: DeviceHingeContext["status"]
  onDraftUrl: (value: string) => void
  onSettings: (next: Settings) => void
  onConfirmClose: (value: boolean) => void
  onClose: () => void
  onDone: () => void
  onApplyUrl: () => void
  onReload: () => void
  onTransport: (action: TransportAction) => void
  onClearDisplay: () => void
  onBackgroundAudio: (enabled: boolean) => void
  onWakeLock: (enabled: boolean) => void
}

export function SettingsView(props: SettingsViewProps) {
  const s = props.settings
  return (
    <NavigationStack background="#09090b">
      <Form
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: <Button title="关闭" action={() => props.onConfirmClose(true)} />,
          principal: (
            <Text font="headline" fontWeight="semibold">
              设置
            </Text>
          ),
          topBarTrailing: <Button title="完成" action={props.onDone} />,
        }}
        confirmationDialog={{
          title: "关闭 Folia？",
          message: <Text font="footnote">正在播放的内容会停止，锁屏/灵动岛的播放信息也会消失。</Text>,
          isPresented: props.confirmClose,
          onChanged: props.onConfirmClose,
          actions: (
            <VStack>
              <Button title="关闭应用" role="destructive" action={props.onClose} />
              <Button title="取消" role="cancel" action={() => props.onConfirmClose(false)} />
            </VStack>
          ),
        }}
      >
        <Section title="网页">
          <TextField
            title="地址"
            value={props.draftUrl}
            onChanged={props.onDraftUrl}
            keyboardType="URL"
            textInputAutocapitalization="never"
            autocorrectionDisabled
            submitLabel="go"
            onSubmit={props.onApplyUrl}
          />
          <Button title="保存并重载" action={props.onApplyUrl} />
          <Button title="只重载" action={props.onReload} />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">运行</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              后台保活会占用系统的后台音频资源，关掉后切到后台可能被系统挂起。
            </Text>
          }
        >
          <Toggle
            title="后台保活"
            value={s.backgroundAudio}
            onChanged={(value) => {
              props.onSettings({ ...s, backgroundAudio: value })
              props.onBackgroundAudio(value)
            }}
          />
          <Toggle
            title="播放时保持屏幕常亮"
            value={s.keepAwake}
            onChanged={(value) => {
              props.onSettings({ ...s, keepAwake: value })
              props.onWakeLock(value && (props.now?.playing ?? false))
            }}
          />
        </Section>

        <Section title="界面">
          <Toggle
            title="全屏铺满（含刘海）"
            value={s.edgeToEdge}
            onChanged={(value) => props.onSettings({ ...s, edgeToEdge: value })}
          />
          {props.hingeStatus === "partiallyOpen" ? (
            <HStack spacing={6}>
              <Image systemName="ipad.landscape" foregroundStyle="secondaryLabel" font="caption" />
              <Text font="footnote" foregroundStyle="secondaryLabel">
                铰链半开：左右分屏布局
              </Text>
            </HStack>
          ) : null}
        </Section>

        <Section header={<Text font="footnote" foregroundStyle="secondaryLabel">上游</Text>}>
          <Button
            title="打开 Folia 上游 Release"
            action={() => Safari.openURL("https://github.com/chthollyphile/folia-major/releases/latest")}
          />
        </Section>

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">正在播放</Text>}
          footer={
            props.now != null && props.now.duration > 0 ? (
              <Text font="footnote" foregroundStyle="secondaryLabel" monospacedDigit>
                {formatTime(props.now.position)} / {formatTime(props.now.duration)} · {props.now.playing ? "播放中" : "已暂停"}
              </Text>
            ) : undefined
          }
        >
          <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="subheadline" fontWeight="semibold" lineLimit={1}>
              {props.now?.title || "—"}
            </Text>
            <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={1}>
              {props.now?.artist || "网页里开始播放后这里会有信息"}
            </Text>
          </VStack>
          <Button title="上一曲" action={() => props.onTransport("prev")} />
          <Button title={props.now?.playing ? "暂停" : "播放"} action={() => props.onTransport("toggle")} />
          <Button title="下一曲" action={() => props.onTransport("next")} />
          <Button title="清空小组件" action={props.onClearDisplay} />
        </Section>
      </Form>
    </NavigationStack>
  )
}
