/** Settings sheet: URL, runtime toggles, upstream link and manual transport controls. */
import {
  Button,
  Form,
  HStack,
  Image,
  NavigationStack,
  Section,
  SecureField,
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
  confirmClose: boolean
  hingeStatus: DeviceHingeContext["status"]
  onSettings: (next: Settings) => void
  onConfirmClose: (value: boolean) => void
  onClose: () => void
  onDone: () => void
  onReload: () => void
  onTransport: (action: TransportAction) => void
  onClearDisplay: () => void
  onBackgroundAudio: (enabled: boolean) => void
  onWakeLock: (enabled: boolean) => void
  onMixWithOthers: (enabled: boolean) => void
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
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">网页</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              播放器已从脚本内置的网页文件启动，不依赖在线站点。音乐搜索、歌单与 AI 配色仍需联网。
            </Text>
          }
        >
          <Button title="重新加载页面" action={props.onReload} />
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

        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">音频</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              播放器始终由 Scripting 原生引擎发声，后台播放与锁屏控制更稳定。网页内的 EQ、自动混音与分轨调音在原生模式下不可用。
            </Text>
          }
        >
          <Toggle
            title="与其他应用混音"
            value={s.mixWithOthers}
            onChanged={(value) => {
              props.onSettings({ ...s, mixWithOthers: value })
              props.onMixWithOthers(value)
            }}
          />
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">Navidrome 音乐库</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              填入自建 Navidrome（Subsonic）服务后重新加载页面，Folia 会用这组地址与账号解析并加载音乐库。密码仅保存在本机并随请求下发，不上传第三方。
            </Text>
          }
        >
          <Toggle
            title="启用 Navidrome"
            value={s.navidromeEnabled}
            onChanged={(value) => props.onSettings({ ...s, navidromeEnabled: value })}
          />
          <TextField
            title="服务器地址"
            value={s.navidromeUrl}
            onChanged={(value) => props.onSettings({ ...s, navidromeUrl: value })}
            prompt="https://music.example.com"
            keyboardType="URL"
            autocorrectionDisabled
          />
          <TextField
            title="用户名"
            value={s.navidromeUsername}
            onChanged={(value) => props.onSettings({ ...s, navidromeUsername: value })}
            autocorrectionDisabled
          />
          <SecureField
            title="密码"
            value={s.navidromePassword}
            onChanged={(value) => props.onSettings({ ...s, navidromePassword: value })}
            prompt="Navidrome 密码"
          />
          <Button title="保存并重新加载页面" action={props.onReload} />
        </Section>
        <Section
          header={<Text font="footnote" foregroundStyle="secondaryLabel">关于锁屏面板</Text>}
          footer={
            <Text font="footnote" foregroundStyle="secondaryLabel">
              「与其他应用混音」关闭时，Folia 独占音频焦点，锁屏/灵动岛才会显示播放面板。打开它可让 Folia 与其他声音同时播放，但系统会收回播放面板。
            </Text>
          }
        />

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
      </Form>
    </NavigationStack>
  )
}
