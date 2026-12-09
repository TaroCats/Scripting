### 菜单栏

在项目编辑器的文件目录中选择「添加菜单栏脚本」创建两个入口文件。点击尚未设置脚本的菜单栏图标，即可选择包含 `mac_menu_bar.tsx` 的项目。右键或按住 Control 点击图标后，选择「选择菜单栏脚本」可更改项目或参数。选定项目后，单击图标打开弹层。再次点击图标或按 Escape 关闭。

在「工具 → 脚本集成 → 菜单栏脚本」中，最多可开启五个菜单栏图标，每个都可以选择或清除脚本。开启后未选脚本会显示默认图标。关闭图标会保留它的脚本和参数。同一项目可以出现在多个位置，并分别使用不同的 JSON 参数。

| 入口文件 | 用途 |
| --- | --- |
| `mac_menu_bar.tsx` | 调用 `MacMenuBar.present(<View />)`，在点击菜单栏状态项时呈现 JSX。 |
| `mac_menu_bar_status.tsx` | 可选。使用 `Script.exit({ text, systemImage })` 返回动态文字、SF Symbols 图标名称，或同时返回两者。省略此文件时显示项目图标。 |

在同一个界面选择项目，并输入和保存 JSON 参数。两个入口通过 `MacMenuBar.parameter` 读取同一份已保存的文本。将输入框留空即可在没有参数的情况下运行。每个槽位分别记住各项目的参数。把项目 A 换成项目 B 时，B 会读取自己保存的参数，未设置时为空。切回 A 会恢复 A 原来的参数。

Scripting 启动、启用槽位、更换项目或保存参数时都会刷新状态，也可以在图标的右键菜单中选择「刷新状态」。刷新失败时，该槽位继续显示所选项目上一次成功的状态。

将 `{"label":"Focus"}` 保存为槽位的 JSON 参数，然后使用下面两个文件，即可在菜单栏和弹层显示相同文字。弹层关闭时，`MacMenuBar.present()` 的 Promise 会完成。

`MacMenuBar.present()` 的第二个参数可传 `{ width, height }`，以点为单位设置弹层大小。宽高可分别指定，传入值须为有限正数。弹层采用 320 × 180 点的最小尺寸，并限制在显示器的可用区域内。可通过根视图的 `frame` 对齐方式调整内容在弹层内的位置。

在槽位的脚本设置中选择内置的「菜单栏计时器」。保存 `{"label":"专注","minutes":25}` 这样的 JSON 参数来设置名称和时长。在弹层中可开始、暂停、继续和停止。关闭弹层后，倒计时仍会继续。

```tsx
// mac_menu_bar_status.tsx
import { MacMenuBar, Script } from "scripting"

const options = JSON.parse(MacMenuBar.parameter.trim() || "{}")
Script.exit({ text: options?.label ?? Script.name, systemImage: "sparkles" })
```

```tsx
// mac_menu_bar.tsx
import { MacMenuBar, Script, Text } from "scripting"

const options = JSON.parse(MacMenuBar.parameter.trim() || "{}")
MacMenuBar.present(
  <Text frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }} padding={16}>
    {options?.label ?? Script.name}
  </Text>,
  { width: 380, height: 240 },
).then(() => Script.exit())
```

### 全局快捷键

右键点击脚本卡片，选择「设置全局快捷键」即可录制、更改或移除组合键。可选的启动参数为 JSON 对象，脚本通过 `Script.queryParameters` 读取。只要 Scripting 正在运行，在其他 App 也可以用快捷键执行项目的普通 `index.tsx`。脚本可以在后台完成，也可以展示普通窗口或浮动面板。每个项目可在此 Mac 上设置一个快捷键。

### 浮动面板

在 Mac 主 App 中，普通项目可调用 `Navigation.presentPanel({ element, placement, width, height })`。位置默认 `center`，也可使用 `left`、`right` 和 `bottom`。可选宽高以点为单位，也可传入以点为单位的 `placement: { x, y }`，从可用区域左上角定位面板左上角；位置会限制在可用区域内。`await Navigation.getPanelAvailableSize()` 返回可用区的 `{ width, height }`，以点为单位，排除菜单栏和 Dock。两个 API 都优先使用脚本窗口所在的显示器，其次使用鼠标所在的显示器。面板背景透明。脚本可在 JSX 中绘制半透明底色，并保持文字和控件不透明。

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
