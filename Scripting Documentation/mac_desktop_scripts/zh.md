### 菜单栏

在项目编辑器中选择「添加菜单栏脚本」，创建 `mac_menu_bar_status.tsx`。在「工具 → 脚本集成 → 菜单栏脚本」中最多开启五个槽位。点击空槽位可以选择脚本。右键或按住 Control 点击任意槽位，可以修改配置、编辑入口或刷新会话。关闭槽位会保留脚本和参数。

每次运行调用一次 `MacMenuBarStatus.present(<View />)`，其 Promise 在 JSX 挂载到菜单栏后完成。`useState` 和 `useEffect` 等 hooks 持续生效，视图内的控件处理左键点击。状态项适合紧凑的内容，纯图标按钮应提供辅助功能标签。

`MacMenuBarStatus.parameter` 返回当前槽位为该项目保存的原始 JSON 文本。未设置时为空字符串。同一项目可以绑定到多个槽位，各自拥有独立的参数和运行状态。

从状态项控件调用 `MacMenuBar.present(<View />)` 可打开锚定弹层，调用 `Navigation.present` 可打开窗口，调用 `Navigation.presentPanel` 可打开浮动面板。每个槽位同时可打开一个顶层界面。关闭界面后，状态会话继续运行。呈现 Promise 返回 `Navigation.useDismiss()` 传入的值，普通关闭时返回 `undefined`。

弹层可选传入 `{ width, height }`，以点为单位，数值必须为有限正数。最小尺寸为 320 × 180 点，并限制在显示器可用区域内。按 Escape、点击外部或切换 App 可关闭弹层。

选择内置「菜单栏计时器」，保存 `{"label":"专注","minutes":25}` 这样的参数。点击倒计时打开控制弹层，可开始、暂停、继续或停止。关闭弹层后，倒计时会继续在菜单栏显示。

```tsx
// mac_menu_bar_status.tsx
import { Button, MacMenuBar, MacMenuBarStatus, Text, useState } from "scripting"

const { label = "Focus" } = JSON.parse(MacMenuBarStatus.parameter || "{}")

function Status() {
  const [count, setCount] = useState(0)
  return <Button title={`${label} · ${count}`} buttonStyle="plain" action={() => {
    setCount(count + 1)
    MacMenuBar.present(<Text>{`${label} · ${count + 1}`}</Text>, {
      width: 360,
      height: 200,
    }).catch(console.error)
  }} />
}

MacMenuBarStatus.present(<Status />).catch(console.error)
```

### 全局快捷键

右键点击脚本卡片，选择「设置全局快捷键」即可录制、更改或移除组合键。可选的启动参数为 JSON 对象，脚本通过 `Script.queryParameters` 读取。只要 Scripting 正在运行，在其他 App 也可以用快捷键执行项目的普通 `index.tsx`。脚本可以在后台完成，也可以展示普通窗口或浮动面板。每个项目可在此 Mac 上设置一个快捷键。

### 浮动面板

在 Mac 主 App 中，普通项目可调用 `Navigation.presentPanel({ element, placement, width, height })`。位置默认 `center`，也可使用 `left`、`right` 和 `bottom`。可选宽高以点为单位，也可传入以点为单位的 `placement: { x, y }`，从可用区域左上角定位面板左上角；位置会限制在可用区域内。`await Navigation.getPanelAvailableSize()` 返回可用区的 `{ width, height }`，以点为单位，排除菜单栏和 Dock。两个 API 都优先使用脚本窗口所在的显示器，其次使用菜单栏槽位所在的显示器，再使用鼠标所在的显示器。面板背景透明。脚本可在 JSX 中绘制半透明底色，并保持文字和控件不透明。

组件内调用 `Navigation.useDismiss()` 获取关闭动作，可将结果返回给等待的脚本。按 Escape 会返回 `undefined`。面板关闭后，脚本可继续执行。设置 `dismissOnClickOutside: true` 后，点击其他窗口或桌面会关闭面板，和按 Escape 一样返回 `undefined`。默认值为 `false`。重复触发同一项目快捷键会聚焦已打开的面板。

```tsx
// index.tsx
import { Button, Navigation, Script, Text, VStack } from "scripting"

function Panel() {
  const dismiss = Navigation.useDismiss()
  return (
    <VStack padding={12} background="rgba(20, 40, 80, 0.55)" cornerRadius={12}>
      <Text foregroundStyle="white">{Script.queryParameters.label ?? Script.name}</Text>
      <Button title="OK" action={() => dismiss("confirmed")} />
    </VStack>
  )
}

async function main() {
  const result = await Navigation.presentPanel<string | undefined>({
    element: <Panel />, placement: "right", width: 320, height: 180,
  })
  Script.exit(result)
}
main()
```
