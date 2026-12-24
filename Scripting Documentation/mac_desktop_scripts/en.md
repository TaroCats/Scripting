### Menu bar

Choose **Add Menu Bar Script** in the project editor to create `mac_menu_bar_status.tsx`. Enable up to five slots in Tools → Script Integrations → Menu Bar Scripts. Click an empty slot to choose a project. Right-click or Control-click any slot to configure it, edit its entry, or refresh its session. Turning off a slot keeps its script and parameters.

Call `MacMenuBarStatus.present(<View />)` once per run. It resolves when the JSX has mounted in the status item. Hooks such as `useState` and `useEffect` keep the view live, and its controls handle left clicks. Keep status views compact and give icon-only buttons an accessibility label.

`MacMenuBarStatus.parameter` returns the raw JSON text for the current slot and project. It is an empty string if the slot has no saved parameter. Two slots can run the same project with separate parameters and state.

From a status control, use `MacMenuBar.present(<View />)` for an anchored popover, `Navigation.present` for a window, or `Navigation.presentPanel` for a floating panel. Each slot can open one top-level presentation at a time. Closing it keeps the status session running. Its promise resolves with the value passed to `Navigation.useDismiss()`, or `undefined` on normal close.

The popover accepts optional `{ width, height }` in points. Use positive finite values. Its minimum size is 320 × 180 points, subject to the display’s usable area. Escape, outside clicks, and switching apps dismiss it.

Select the built-in **Menu Bar Timer** and save a parameter such as `{"label":"Focus","minutes":25}`. Click the countdown to open the controls. Start, pause, resume, or stop the timer there. The countdown continues in the menu bar while its popover is closed.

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

### Global shortcut

Right-click a script card and choose Set Global Shortcut to record, change or remove its key combination. The optional launch parameters are a JSON object available as `Script.queryParameters`. The shortcut runs the project’s ordinary `index.tsx` while Scripting is running, including when another app is active. A script can finish in the background, present an ordinary window, or present a floating panel. Each project has one shortcut on this Mac.

### Floating panel

In the Mac app, call `Navigation.presentPanel({ element, placement, width, height })` from a project. Placement defaults to `center` and also accepts `left`, `right`, and `bottom`. Width and height are optional and measured in points. For a custom position, pass `placement: { x, y }` in points from the upper-left corner of the usable display area. Coordinates locate the upper-left corner of the panel and are constrained to keep the panel onscreen. `await Navigation.getPanelAvailableSize()` returns `{ width, height }` in points, excluding the menu bar and Dock. Both APIs use the script window’s display when available, then the menu bar slot’s display, then the pointer’s display. The panel has a transparent background. A JSX component can draw a translucent background and keep its text and controls opaque.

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
