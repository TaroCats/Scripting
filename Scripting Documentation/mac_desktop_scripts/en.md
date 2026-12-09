### Menu bar

In the project editor’s file navigator, choose **Add Menu Bar Script** to create the two entry files. Click an empty menu bar item to choose a project containing `mac_menu_bar.tsx`. To change the project or its parameter, right-click or Control-click the item and choose **Select Menu Bar Script**. With a project selected, a normal click opens its popover. Click the item again or press Escape to close it.

In Tools → Script Integrations → Menu Bar Scripts, turn up to five menu bar items on or off and choose or clear their scripts. An enabled item with no script shows a default icon. Turning an item off keeps its selection and parameters. Each item can use its own JSON parameter, even when two items run the same project.

| Entry | Purpose |
| --- | --- |
| `mac_menu_bar.tsx` | Call `MacMenuBar.present(<View />)` to show JSX when the item is clicked. |
| `mac_menu_bar_status.tsx` | Optional. Return dynamic text, an SF Symbol name, or both using `Script.exit({ text, systemImage })`. Without this file, the item shows the project’s icon. |

Choose the project and save its JSON parameter in the same view. Both entries read the saved text from `MacMenuBar.parameter`. Leave the field empty to run without a parameter. Each slot remembers the parameter for each project. If you switch from project A to project B, B reads its own saved parameter or an empty string. Switching back restores A’s parameter.

The status refreshes when Scripting starts, when the slot is enabled, when you change the project or save its parameter, and when you choose **Refresh Status** from the item’s context menu. If a refresh fails, the item keeps the selected project’s last successful status in that slot.

Save `{"label":"Focus"}` as the slot’s JSON parameter and use these two files to show the same label in the menu bar and its popover. `MacMenuBar.present()` resolves when the popover closes.

Pass `{ width, height }` as the optional second argument to size the popover in points. You can set either dimension independently. Values must be positive and finite. The popover uses a minimum of 320 × 180 points and fits within the display’s usable area. Use the root view’s frame alignment to position content inside the popover.

Select the built-in **Menu Bar Timer** in a slot’s script settings. Save a JSON parameter such as `{"label":"Focus","minutes":25}` to set its name and duration. Use Start, Pause, Resume, and Stop in the popover. Closing the popover keeps the countdown running.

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

### Global shortcut

Right-click a script card and choose Set Global Shortcut to record, change or remove its key combination. The optional launch parameters are a JSON object available as `Script.queryParameters`. The shortcut runs the project’s ordinary `index.tsx` while Scripting is running, including when another app is active. A script can finish in the background, present an ordinary window, or present a floating panel. Each project has one shortcut on this Mac.

### Floating panel

In the Mac app, call `Navigation.presentPanel({ element, placement, width, height })` from a project. Placement defaults to `center` and also accepts `left`, `right`, and `bottom`. Width and height are optional and measured in points. For a custom position, pass `placement: { x, y }` in points from the upper-left corner of the usable display area. Coordinates locate the upper-left corner of the panel and are constrained to keep the panel onscreen. `await Navigation.getPanelAvailableSize()` returns `{ width, height }` in points, excluding the menu bar and Dock. Both APIs use the script window’s display when available, otherwise the pointer’s display. The panel has a transparent background. A JSX component can draw a translucent background and keep its text and controls opaque.

Use the callback from `Navigation.useDismiss()` to close the panel and return a value. Escape resolves the promise with `undefined`. The script can continue after the panel closes. Pass `dismissOnClickOutside: true` to close the panel when the user clicks another window or the desktop. This resolves with `undefined`, like Escape. The default is `false`. Repeating a project’s shortcut focuses its existing panel.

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
