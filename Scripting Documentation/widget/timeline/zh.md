# 用 Widget.presentTimeline 安排小组件内容

如果已经知道小组件接下来要显示什么、何时切换，可以在 `widget.tsx` 中一次提交这些内容。在 iPhone 和 iPad 上，WidgetKit 会按时间线切换视图，每次切换无需重新运行脚本。只需显示当前内容时，继续使用 `Widget.present` 即可。

## 示例：每天上午的课表

假设每天 09:00 上课，09:45 下课。脚本先判断当前处于哪个阶段，再添加今天剩余的变化。这样即使用户在 09:20 才添加小组件，也会直接看到「上课中」。

```tsx
// widget.tsx
import { Text, Widget } from "scripting"

const now = new Date()
const start = new Date(now)
start.setHours(9, 0, 0, 0)
const end = new Date(now)
end.setHours(9, 45, 0, 0)
const tomorrow = new Date(now)
tomorrow.setHours(24, 0, 0, 0)

const before = <Text>09:00 数学课</Text>
const during = <Text>上课中 · 09:45 下课</Text>
const after = <Text>今天的课已结束</Text>

const current = now < start ? before : now < end ? during : after
const entries = [{ date: now, node: current }]
if (now < start) entries.push({ date: start, node: during })
if (now < end) entries.push({ date: end, node: after })

Widget.presentTimeline(entries, { policy: "after", date: tomorrow })
```

| 脚本运行时间 | 首先显示 | 后续安排 |
| --- | --- | --- |
| 08:30 | 09:00 数学课 | 09:00 显示上课中，09:45 显示课程结束 |
| 09:20 | 上课中 · 09:45 下课 | 09:45 显示课程结束 |
| 10:00 | 今天的课已结束 | 等待次日的时间线 |

示例按设备当地时间计算。刷新策略中的 `tomorrow` 表示次日零点，从那时起系统可以请求新一天的课表。WidgetKit 决定实际切换和刷新时间，可能有延迟。

## 参数

```ts
Widget.presentTimeline(
  entries: Array<{ date: Date, node: VirtualNode }>,
  reloadPolicy?: WidgetReloadPolicy
): void
```

- `entries` 至少包含一条。每条的 `date` 是有效的 JavaScript `Date`，表示该视图开始生效的时间。日期必须严格递增，不能重复。建议第一条从当前时间开始。
- `node` 是该时间点要显示的完整视图，例如 `<Text>上课中</Text>` 或自定义组件 `<Lesson />`。
- `reloadPolicy` 决定何时请求**下一条时间线**。当前时间线里各视图的切换时间由各自的 `date` 决定。

| 刷新策略 | 何时请求新时间线 |
| --- | --- |
| `{ policy: "atEnd" }`（默认） | 最后一条内容生效后 |
| `{ policy: "after", date: tomorrow }` | 指定时间或之后 |
| `{ policy: "never" }` | 不安排自动刷新，已提交的条目仍会切换 |

## 使用提示

- 每次运行只能调用一次 `Widget.present` 或 `Widget.presentTimeline`。提交前准备好各条目需要的数据。
- App 内预览和当前 Mac 版本只显示已生效的最后一条。如果所有条目都在未来，则显示第一条。可在 iPhone 或 iPad 主屏幕查看自动切换效果。
- 只为内容发生变化的时间点创建条目。条目和不同的图片会占用内存，建议只安排近期变化并尽量复用图片。
