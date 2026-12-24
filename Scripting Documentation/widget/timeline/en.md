# Scheduling widget content with Widget.presentTimeline

When you know what your widget should show and when it should change, submit those views together in `widget.tsx`. On iPhone and iPad, WidgetKit can switch between the views without running the script again for each change. Use `Widget.present` when you only need the current view.

## Example: A daily class schedule

A math class starts at 09:00 and ends at 09:45 every day. The script chooses the current view first, then adds only the changes still to come today. Someone who adds the widget at 09:20 sees the class in progress immediately.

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

const before = <Text>Math at 09:00</Text>
const during = <Text>In class · Ends at 09:45</Text>
const after = <Text>Classes over for today</Text>

const current = now < start ? before : now < end ? during : after
const entries = [{ date: now, node: current }]
if (now < start) entries.push({ date: start, node: during })
if (now < end) entries.push({ date: end, node: after })

Widget.presentTimeline(entries, { policy: "after", date: tomorrow })
```

| Script runs at | Initial view | Remaining changes |
| --- | --- | --- |
| 08:30 | Math at 09:00 | Show the class in progress at 09:00 and the end of class at 09:45 |
| 09:20 | In class · Ends at 09:45 | Show the end of class at 09:45 |
| 10:00 | Classes over for today | Wait for the next day's timeline |

The example uses the device’s local time. In the reload policy, `tomorrow` means midnight at the start of the next day, the earliest time to request that day's schedule. WidgetKit controls the actual timing of transitions and reloads, so either may be delayed.

## Parameters

```ts
Widget.presentTimeline(
  entries: Array<{ date: Date, node: VirtualNode }>,
  reloadPolicy?: WidgetReloadPolicy
): void
```

- `entries` must contain at least one entry. Each `date` is a valid JavaScript `Date` that specifies when the view takes effect. Dates must be strictly increasing, with no duplicates. Start the first entry at the current time.
- `node` is the complete view for that entry, such as `<Text>In class</Text>` or a custom component like `<Lesson />`.
- `reloadPolicy` controls when to request the **next timeline**. Each entry’s `date` controls the transition to that view in the current timeline.

| Reload policy | When to request a new timeline |
| --- | --- |
| `{ policy: "atEnd" }` (default) | After the last entry takes effect |
| `{ policy: "after", date: tomorrow }` | At or after the specified date |
| `{ policy: "never" }` | No automatic reload. Scheduled entries still take effect. |

## Usage tips

- Call either `Widget.present` or `Widget.presentTimeline` once per run. Prepare the data for every entry before submitting the timeline.
- In-app previews and the current Mac version show only the most recent entry that has taken effect, or the first entry if all dates are in the future. To see automatic transitions, add the widget to the Home Screen on iPhone or iPad.
- Create entries only when the content changes. Each entry and each distinct image uses memory. Schedule near-term changes and reuse images where possible.
