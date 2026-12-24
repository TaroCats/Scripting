在 **Scripting** 应用中，`Button` 组件允许您创建具有可自定义动作、标签、样式和角色的交互式元素。按钮可以触发动作、执行意图，并根据配置显示不同的视觉样式。本指南提供了关于如何使用 `Button` API 的详细说明，包括其属性、角色、样式及示例。

---

## `Button`

### 描述
您可以通过提供一个 **动作**（action）或 **意图**（intent）以及一个 **标签**（label）来创建按钮。标签可以是简单的文本、图标或复杂的视图。按钮是创建交互界面的关键，例如提交表单或在页面之间导航。

### 属性
| **属性**            | **类型**                                                                                        | **描述**                                                                                                           |
|----------------------|------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| `title`             | `string`                                                                                       | 按钮上显示的文本标签。                                                                                             |
| `systemImage`       | `string` *(可选)*                                                                              | 按钮标题旁边显示的系统图标名称。                                                                                   |
| `image` | `string` | 本地图片文件的绝对路径。与 `title` 搭配使用，与 `systemImage` 互斥。 |
| `label` | `VirtualNode` | 完整的按钮标签。与 `title`、`systemImage`、`image` 和 `children` 互斥。 |
| `children`          | `VirtualNode` 或 `VirtualNode[]`                                                               | 用作按钮标签的自定义视图，替代 `title`。                                                                           |
| `role`              | `'destructive' \| 'cancel' \| 'close' \| 'confirm'` *(可选)*                                                            | 描述按钮的用途。`destructive` 用于标记执行潜在危险操作的按钮，`cancel` 表示取消操作。                                 |
| `intent`            | `AppIntent<any>`                                                                               | 当按钮被触发时执行的意图。适用于 `Widget` 或 `LiveActivity`。详情见 `Interactive Widget and LiveActivity`。         |
| `action`            | `() => void`                                                                                   | 用户触发按钮时执行的函数。                                                                                         |

---

### 自定义图标和标签

在 iOS 和 macOS App 中，`Button` 和 `Label` 的 `image` 都接受本地文件绝对路径。以下示例假设临时目录中已有 `save.png`，且 `save` 是保存操作。

```tsx
const path = Path.join(FileManager.temporaryDirectory, "save.png")

const saveButton = <Button title="保存" image={path} action={save} />
const namedLabel = <Label title="保存" image={path} />
const customButton = <Button action={save} label={
  <Label title={<Text>保存</Text>} icon={<Image filePath={path} />} />
} />
```

用 `Label.icon` 自定义图标时，`title` 可以是字符串或视图。为标签提供清楚的操作名称，避免 VoiceOver 重复朗读装饰图标。也可以继续将自定义标签写在 `Button` 的子视图中。

### `ButtonStyle`
定义按钮的视觉外观。

| **值**                  | **描述**                                                                                   |
|-------------------------|-------------------------------------------------------------------------------------------|
| `automatic`            | 根据按钮的上下文设置默认样式。                                                              |
| `bordered`             | 标准的带边框样式。                                                                          |
| `borderedProminent`    | 突出的带边框样式，更加醒目。                                                                |
| `borderless`           | 无边框样式。                                                                                |
| `plain`                | 简洁的样式，具有最少的装饰，但仍可在按下、聚焦或启用状态下提供视觉反馈。                     |

---

### `ButtonBorderShape`
指定 `bordered` 或 `borderedProminent` 样式按钮的边框形状。

| **值**                          | **描述**                                                                                  |
|---------------------------------|------------------------------------------------------------------------------------------|
| `automatic`                     | 由系统决定适当的形状。                                                                     |
| `capsule`                       | 胶囊形状的边框。                                                                          |
| `circle`                        | 圆形边框。                                                                                |
| `roundedRectangle`              | 带圆角的矩形边框。                                                                        |
| `buttonBorder`                  | 由环境决定最终的边框形状。                                                                |
| `{ roundedRectangleRadius: number }` | 带特定角半径的圆角矩形。                                                              |

---

### `ControlSize`
定义按钮和其他控件的尺寸。

| **值**        | **描述**                                                                                        |
|---------------|------------------------------------------------------------------------------------------------|
| `mini`        | 最小的控件尺寸。                                                                               |
| `small`       | 紧凑的控件尺寸。                                                                               |
| `regular`     | 标准的控件尺寸。                                                                               |
| `large`       | 较大的控件尺寸。                                                                               |
| `extraLarge`  | 最大的控件尺寸，通常用于高强调或无障碍场景。                                                    |

---

### `CommonViewProps`
这些属性可用于自定义视图中按钮的外观和行为。

JSX 同时接受按钮自身的 `ButtonProps` 和 `CommonViewProps` 中的通用视图属性。例如，`buttonStyle`、`padding`、`background` 和 `clipShape` 都可以直接用于 `<Button>`，不需要在 `ButtonProps` 中重复声明。精确查询 `Button` 或 `ButtonProps` API 时，也会列出通用 JSX 属性及其声明来源。

参阅 [buttonStyle](scripting://doc?title=buttonStyle)、[前景和背景样式](scripting://doc?title=foregroundStyle%20%26%20background)以及 [clipShape 与圆角](scripting://doc?title=clipShape)。

| **属性**             | **类型**                  | **描述**                                                                                                   |
|-----------------------|--------------------------|-----------------------------------------------------------------------------------------------------------|
| `controlSize`        | `ControlSize`            | 设置视图中控件的尺寸。                                                                                    |
| `buttonStyle`        | `ButtonStyle`            | 应用自定义交互行为和按钮外观。                                                                            |
| `buttonBorderShape`  | `ButtonBorderShape`      | 指定 `bordered` 和 `borderedProminent` 按钮样式的边框形状。                                               |

---

## 示例用法

### 带动作的基础按钮
```tsx
<Button title="Sign in" action={handleSignIn} />
```

### 带系统图标的按钮
```tsx
<Button title="Delete" systemImage="trash" role="destructive" action={handleDelete} />
```

### 自定义标签按钮
```tsx
<Button>
  <Text>Custom Label</Text>
</Button>
```

### 执行 AppIntent 的按钮
```tsx
<Button
  title="Start Workout"
  intent={MyStartWorkoutIntent({ duration: 30 })}
  buttonStyle="borderedProminent"
/>
```

### 设置按钮样式
```tsx
<Group
  buttonStyle="bordered"
  buttonBorderShape={{ roundedRectangleRadius: 8 }}
  controlSize="large"
>
  <Button title="Save" action={handleSave} />
</Group>
```

---

### 注意事项
- 使用 `role` 指定具有特定用途的按钮，例如取消或危险操作按钮。
- 将 `buttonStyle` 和 `buttonBorderShape` 结合使用，为整个视图提供一致的主题。
- `intent` 属性将按钮与 `Widget` 和 `LiveActivity` 集成，实现无缝交互。

关于 `AppIntent` 的更多细节，请参阅 `Interactive Widget and LiveActivity` 文档。

## List 一行放多个按钮

SwiftUI 的自动按钮风格可能参与整行 List 的点击行为。需要独立响应的按钮应显式设置 `buttonStyle="borderless"`。以下组件均从 `scripting` 导入，无需 Node 包。

如果还希望减少按钮装饰，可以使用 `plain`。行布局方式参阅[自定义 List 行](scripting://doc?title=Display%20data%20inside%20a%20row)。为每个按钮保留清楚的标题或无障碍标签，便于 VoiceOver 用户区分操作。

```tsx
import { Button, HStack, List, Navigation, NavigationStack } from "scripting"

function Actions() {
  return <NavigationStack>
    <List>
      <HStack>
        <Button title="Start" buttonStyle="borderless" action={() => console.log("start")} />
        <Button title="Stop" buttonStyle="borderless" action={() => console.log("stop")} />
      </HStack>
    </List>
  </NavigationStack>
}
void Navigation.present({ element: <Actions /> })
```
