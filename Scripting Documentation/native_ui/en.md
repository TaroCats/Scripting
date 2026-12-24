# Present native pages with UIKit and AppKit

Use `UIKit` on iPhone and iPad or `AppKit` on Mac. Module names are case-sensitive. Keep your project's `index.tsx` entry and import the controller and controls from the platform module. Run one example for your platform at a time.

## iPhone and iPad

The first tap updates the count. The second closes the page. The promise returned by `present` resolves after dismissal, and the script returns the final count.

```ts
import { UIViewController, UIButton, UIButtonType, UIControlState, present, dismiss } from "UIKit"
import { Script } from "scripting"

class CounterController extends UIViewController {
  count = 0

  override viewDidLoad() {
    super.viewDidLoad()
    const button = UIButton.buttonWithType(UIButtonType.system)
    button.frame = { x: 24, y: 96, width: 280, height: 56 }
    button.setTitle_forState("Count 0", UIControlState.normal)
    button.accessibilityHint = "Closes after two taps"
    button.on("touchUpInside", () => {
      button.setTitle_forState("Count " + ++this.count, UIControlState.normal)
      if (this.count === 2) dismiss(this)
    })
    this.view.addSubview(button)
  }
}

const page = new CounterController()
present(page).then(() => Script.exit(page.count))
```

## Present and navigate between UIKit pages

Choose how the user should return.

| Goal | Call | Returning |
| --- | --- | --- |
| Open the second page after the first closes | In an async function, use `await present(first)` followed by `await present(second)` | Each promise resolves when its page closes |
| Open another page over the current page | Call `await this.present(detail, true)` from a button handler | The new page calls `this.dismiss()` to reveal the same underlying instance |
| Navigate to a detail page | `this.navigationController?.pushViewController(detail, true)` | Use the system Back button, swipe from the edge or call `popViewControllerAnimated(true)` |

Run this standalone iOS main app example in `index.tsx`. The navigation controller opens full screen. Choose Show details, then Open settings. Drag the sheet between two heights, choose Done, go back to Home and choose Close to end the script.

```ts
import {
  UIViewController, UINavigationController, UIButton, UIButtonType,
  UIControlState, UIModalPresentationStyle, UIModalTransitionStyle,
  UISheetPresentationControllerDetent as Detent, present
} from "UIKit"
import { Script } from "scripting"

class Page extends UIViewController {
  addButton(title: string, y: number, action: () => void) {
    const button = UIButton.buttonWithType(UIButtonType.system)
    button.frame = { x: 24, y, width: 260, height: 52 }
    button.setTitle_forState(title, UIControlState.normal)
    button.on("touchUpInside", action)
    this.view.addSubview(button)
  }
}

class Settings extends Page {
  override viewDidLoad() {
    super.viewDidLoad()
    this.addButton("Done", 56, () => this.dismiss(true))
  }
}

class Detail extends Page {
  override viewDidLoad() {
    super.viewDidLoad()
    this.title = "Details"
    this.addButton("Open settings", 144, () => {
      const settings = new Settings()
      settings.modalPresentationStyle = UIModalPresentationStyle.pageSheet
      settings.isModalInPresentation = true
      const sheet = settings.sheetPresentationController
      if (sheet) {
        sheet.detents = [Detent.medium(), Detent.large()]
        sheet.prefersGrabberVisible = true
      }
      this.present(settings, true).then(() => console.log("Settings closed"))
    })
    this.addButton("Back", 208, () => {
      this.navigationController?.popViewControllerAnimated(true)
    })
  }
}

class Home extends Page {
  override viewDidLoad() {
    super.viewDidLoad()
    this.title = "Home"
    this.addButton("Show details", 144, () => {
      this.navigationController?.pushViewController(new Detail(), true)
    })
    this.addButton("Close", 208, () => this.dismiss(true))
  }
}

const nav = new UINavigationController(new Home())
nav.modalPresentationStyle = UIModalPresentationStyle.fullScreen
nav.modalTransitionStyle = UIModalTransitionStyle.crossDissolve
present(nav).then(() => Script.exit())
```

- Set `modalPresentationStyle` on the controller you present. The default is `pageSheet`. Choose `fullScreen` for full-screen content. Other options are `formSheet`, `overFullScreen` and `automatic`. To present a navigation stack, configure the navigation controller itself.
- Set `modalTransitionStyle` to `coverVertical`, `flipHorizontal` or `crossDissolve`. UIKit adapts the presentation to the style and available space. Presentation, dismissal and navigation methods animate by default. Pass `false` to skip the animation.
- Choose a sheet style before reading `sheetPresentationController`. It can be `null` for other styles. List detents from smallest to largest. Set `isModalInPresentation` to `true` to prevent interactive dismissal and provide an accessible close button.
- `navigationController` identifies the enclosing stack. Its `topViewController` is the current top page. Popping the root returns `null`. Use `dismiss()` to close the whole stack. A full-screen cover can trigger `viewDidDisappear` on the underlying page, so avoid ending the script in that callback.
- Inspect presentation relationships with `presentingViewController` and `presentedViewController`, and containment with `parent` and `children`. Only controllers managed by this script are returned. Embedded entries have a host-defined size and accept a single root page.

## Mac

Mac buttons use the `action` event. In the main app, you can pass a window title and size or just the controller. In embedded entries, omit window options because the host supplies the display area.

```ts
import { NSViewController, NSButton, present, dismiss } from "AppKit"
import { Script } from "scripting"

class CounterController extends NSViewController {
  count = 0

  override viewDidLoad() {
    super.viewDidLoad()
    const button = new NSButton()
    button.frame = { x: 40, y: 54, width: 240, height: 42 }
    button.title = "Count 0"
    button.on("action", () => {
      button.title = "Count " + ++this.count
      if (this.count === 2) dismiss(this)
    })
    this.view.addSubview(button)
  }
}

const page = new CounterController()
present(page, { title: "Counter", width: 320, height: 150 })
  .then(() => Script.exit(page.count))
```

## Pages and events

- `scripting-ts eval` can import the platform module directly. On iOS, try `scripting-ts eval "import { Script } from 'scripting'; import { UISlider } from 'UIKit'; Script.exit(new UISlider().value)"`. On Mac, import `NSButton` from `AppKit` and read `new NSButton().title`.
- `scripting-ts project` runs a project entry and `scripting-ts run` runs a file. Both support `UIKit` on iPhone and iPad and `AppKit` on Mac.
- To preview a native page with `scripting-ts preview_ui`, import the platform module directly in your entry `.tsx` file and call `present(...)`. For JSX, keep the default component export. The component receives `--props`.
- An installed project launched with `Script.run({ name: "Counter" })` can import the platform module once the call is authorized.
- A `scripting-file` chat card renders SwiftUI only. Default-export a JSX function component from the `.tsx` file. File cards and inline `scripting` blocks do not load native modules.
- Create a new controller for each presentation. Configure the view in `viewDidLoad()` and add controls with `this.view.addSubview(...)`.
- Call the function returned by `on` to stop listening early. Once the page closes, stop using controls created inside it.
- Other entries that support native pages keep their own parameters, return values and completion rules. Continue using JSX for SwiftUI widgets in `widget.tsx`. Existing JSX code also works in other entries.

## Map Objective-C APIs to TypeScript

Select the Objective-C declaration in Apple's documentation. A leading `+` means a class method and `-` means an instance method. The method name including its colons is the selector. Each colon takes one argument. For ordinary calls, drop the last colon and replace the other colons with underscores. Keep the arguments in order. Use the editor's declarations to distinguish properties from methods.

| Objective-C | TypeScript |
| --- | --- |
| `[[UILabel alloc] init]` | `new UILabel()` |
| `[[UIImageView alloc] initWithImage:image]` | `UIImageView.alloc().initWithImage(image)` |
| `[UIButton buttonWithType:UIButtonTypeSystem]` | `UIButton.buttonWithType(UIButtonType.system)` |
| `[label sizeToFit]` | `label.sizeToFit()` |
| `[slider setValue:0.5 animated:NO]` | `slider.setValue_animated(0.5, false)` |
| `[button setTitle:@"OK" forState:UIControlStateNormal]` | `button.setTitle_forState("OK", UIControlState.normal)` |
| `[label setTextColor:UIColor.systemBlueColor]` | `label.textColor = UIColor.systemBlueColor` |
| `[view isHidden]` | `view.hidden` |
| `[button setTitle:@"OK"]` (Mac) | `button.title = "OK"` |
| `[view setFrame:NSMakeRect(8, 20, 160, 44)]` (Mac) | `view.frame = { x: 8, y: 20, width: 160, height: 44 }` |

- Use `new` only when the class has a zero-argument initializer. For other initializers, chain `alloc()` with `initWith…`. Call factory methods directly on the class.
- Use `null` for `nil`, booleans for `BOOL`, and JS numbers and strings for numeric and string values. Pass arrays and plain objects for arrays and string-keyed dictionaries. Use the four fields above for `CGRect`, `{ x, y }` for `CGPoint`, `{ width, height }` for `CGSize` and `{ location, length }` for `NSRange`.
- Import enums and option sets from the same module. Combine flags with bitwise OR, for example `UIControlEvents.touchUpInside | UIControlEvents.valueChanged`. The `on` method takes one event name as a string.

### Blocks and delegates

Where the declaration shows a callback, pass a function. For example, call `fade(button)` from a UIKit button handler using this helper.

```ts
import { UIView } from "UIKit"

function fade(view: UIView) {
  UIView.animateWithDuration_animations_completion(
    0.25,
    () => { view.alpha = 0.5 },
    finished => { if (finished) console.log(view.alpha) }
  )
}
```

For supported `delegate` and `dataSource` properties, assign an object that implements the protocol methods. Use the same selector naming rules. Check the TypeScript declarations for required methods and return types. Call this helper from a page callback with a table already in the view. Methods that return row counts or cells must return synchronously, so omit `async`.

```ts
import { UITableView, UITableViewCell, UITableViewCellStyle } from "UIKit"

function configure(table: UITableView) {
  const items = ["Apple", "Pear"]
  table.dataSource = {
    tableView_numberOfRowsInSection() {
      return items.length
    },
    tableView_cellForRowAtIndexPath(table, path) {
      const cell = table.dequeueReusableCellWithIdentifier("fruit") ??
        UITableViewCell.alloc().initWithStyle_reuseIdentifier(
          UITableViewCellStyle.default, "fruit"
        )
      cell.textLabel.text = items[path.row]
      return cell
    }
  }
  table.reloadData()
}
```

## Look up classes and invoke methods by name

Request the `objcRuntime` script permission before calling `getClass`, using explicit `.send()` or accessing undeclared classes and members. Synchronous calls cannot prompt and throw `SCRIPT_API_ACCESS_DENIED` if approval is missing or revoked. Ordinary use of declared classes and members does not require this permission.

Import `getClass` from your platform module and pass an Objective-C runtime class name. A string literal naming a declared class gives you its inferred type. Both classes and instances support `send(selector, ...args)`. Keep the full selector, including the final colon. Use this form for names containing literal underscores, collisions with JS members or ambiguous property access.

```ts
import { Script } from "scripting"
import { getClass, UISlider } from "UIKit"

async function main() {
  const granted = await Script.requestAccess(["objcRuntime"])
  if (!granted.includes("objcRuntime")) return
  const Slider = getClass("UISlider")
  console.log(Slider === UISlider)
  const slider = new Slider()
  slider.send("setValue:animated:", 0.75, false)
  return slider.send<number>("value")
}
main().then(value => Script.exit(value))
```

You can also pass a variable. This Mac example creates a UUID object by name. The type argument in `send<string>` tells TypeScript what to expect. It does not convert the result to a string.

```ts
import { Script } from "scripting"
import { getClass } from "AppKit"

async function identifier(className: string) {
  const granted = await Script.requestAccess(["objcRuntime"])
  if (!granted.includes("objcRuntime")) return
  const Constructor = getClass(className)
  return new Constructor().send<string>("UUIDString")
}

identifier("NSUUID").then(value => Script.exit(value))
```

## Read error outputs from Objective-C methods

Import `objectOut` from the platform module and pass the slot as the final argument to `.send()`. Check the native method's result for failure, then read the error with `slot.read()`. You can reuse the slot. Each call clears its previous value. Only `objcRuntime` is needed here.

| Platform module and slot | Examples | Result |
| --- | --- | --- |
| `objectOut("NSError")` from AppKit or UIKit | NSFileManager's `attributesOfItemAtPath:error:` and `contentsOfDirectoryAtPath:error:` | An NSError proxy or `null` |
| `objectOut("NSDictionary")` from AppKit | NSAppleScript's `compileAndReturnError:`, `executeAndReturnError:` and `executeAppleEvent:error:` | A snapshot of the error dictionary or `null` |
| `objectOut("NSError")` from AppKit | `setDeviceID:error:` on AUAudioUnit and `startAndReturnError:` on AVAudioEngine | An NSError proxy or `null` |

The SDK declarations for Foundation, AppKit or UIKit, and AVFAudio determine which methods accept a single final `NSError **`. The other parameter and result types must also be supported. This includes class methods, instance methods and initializers. For example, `getClass("NSRegularExpression").alloc().initWithPattern_options_error("[", 0, slot)` returns `null` and fills the slot. Check it before reusing it. Without an error slot, a failed initializer still throws. An arbitrary object pointer cannot substitute for an error output.

On Mac, after granting `objcRuntime`, select the audio device while the engine is stopped. This example reuses the current output, starts a silent graph and immediately stops it. The system default device stays unchanged. Both methods return a boolean. On `false`, read the error before reusing the slot.

```ts
import { getClass, objectOut } from "AppKit"
import type { NSObject } from "Foundation"

const engine = new (getClass("AVAudioEngine"))()
const unit = engine.send<NSObject>("outputNode").send<NSObject>("AUAudioUnit")
const deviceID = unit.send<number>("deviceID")
const error = objectOut("NSError")
try {
  if (!unit.send<boolean>("setDeviceID:error:", deviceID, error)) {
    throw new Error(String(error.read()?.send("localizedDescription") ?? "setDeviceID failed"))
  }
  engine.send("mainMixerNode")
  if (!engine.send<boolean>("startAndReturnError:", error)) {
    throw new Error(String(error.read()?.send("localizedDescription") ?? "Audio engine failed to start"))
  }
  console.log(engine.send("isRunning"))
} finally {
  engine.send("stop")
}
```

This Mac example raises a local error and reads error number 42. Controlling other apps still requires macOS Automation permission.

```ts
import { Script } from "scripting"
import { getClass, objectOut } from "AppKit"

async function main() {
  const grants = await Script.requestAccess(["objcRuntime"])
  if (!grants.includes("objcRuntime")) return

  const script = getClass("NSAppleScript").alloc()
    .initWithSource('error "local test" number 42')
  const info = objectOut("NSDictionary")
  const result = script.send("executeAndReturnError:", info)
  if (result === null) console.log(info.read()?.NSAppleScriptErrorNumber) // 42
}

main().catch(console.error).finally(() => Script.exit())
```

For C functions, use `FFI.objectOut`. It creates a signature descriptor. Allocate a fresh slot with `.allocate()` for each call and read `.value`. The two kinds of slots are not interchangeable.

## Use FFI with native methods

With both `objcRuntime` and `cRuntime` granted, you can pass instances from the current run to C functions declared with `objc("ClassName")` on the main thread. You can call `.send()` on returned object proxies. See the FFI guide for object ownership, CF sharing, Class and SEL.

### Enumerate an array with a Block

The NSArray method `enumerateObjectsUsingBlock:` accepts an FFI Block with the exact signature below. This Mac example stops at the first element. On iPhone or iPad, import `getClass` from `UIKit`.

```ts
import { Script } from "scripting"
import { getClass } from "AppKit"
import { block, objc, pointer } from "FFI"

async function main() {
  const grants = await Script.requestAccess(["objcRuntime", "cRuntime"])
  if (!grants.includes("objcRuntime") || !grants.includes("cRuntime")) return

  const items = new (getClass("NSMutableArray"))()
  items.send("addObject:", "first")
  items.send("addObject:", "second")
  const visit = block({
    returns: "void",
    parameters: [objc("NSObject"), "size_t", pointer("bool")]
  }).bind((item, index, stop) => {
    console.log(index, item?.send("description")) // 0 first
    stop?.write(0, true)
  })
  try {
    items.send("enumerateObjectsUsingBlock:", visit)
  } finally {
    visit.dispose()
  }
}

main().catch(console.error).finally(() => Script.exit())
```

`stop` is valid only during the current callback. This array callback runs synchronously on the main thread. C function pointers and Blocks use different calling conventions and cannot be interchanged.

### Copy bytes between NSData and a buffer

NSMutableData's `appendBytes:length:` reads bytes from a pointer. NSData's `getBytes:length:` writes bytes to a pointer. Both require `pointer("uint8_t")`. The byte count must fit the source data and destination buffer. Run this snippet after the two permission checks above.

```ts
const data = new (getClass("NSMutableData"))()
const bytes = pointer("uint8_t").allocate(2)
try {
  bytes.write(0, 72)
  bytes.write(1, 105)
  data.send("appendBytes:length:", bytes, 2)
  bytes.write(0, 0)
  data.send("getBytes:length:", bytes, 2)
  console.log(bytes.read(0), bytes.read(1)) // 72 105
} finally {
  bytes.dispose()
}
```

## Troubleshooting

- For `classNotFound`, check the platform, OS version and capitalization of the runtime class name.
- For `selectorNotFound`, check the receiver, spelling and colon count. Make sure you called a class method on the class or an instance method on the object.
- For `invalidArgument` or `unsupportedSignature`, check argument counts and types. Use fixed-argument methods and supported structures and callback signatures. Avoid variadic methods, raw pointers and manual memory management. Inspect the error's `code`, `selector` and `message` for details.

## Receive system notifications

Call `center.send("addObserverForName:object:queue:usingBlock:", name, null, null, handler)` and cancel with `center.send("removeObserver:", token)`. Notifications are delivered on the main thread in the original page or script. Read fields during the callback because the notification proxy expires on return. Background notifications require no userInfo and a nil, string or number sender. Other payloads raise wrongThread. Removal, page closure and exit cancel pending delivery. Permissions are checked again at delivery. A binding stops with queueOverflow above 256 pending events.

## Asynchronous object completions

In an authorized script this completion runs once on the main thread of the original page or script. On success data is a Uint8Array. On failure inspect the NSError. Keep the script running until completion.

```ts
const provider = getClass("NSItemProvider").alloc().initWithObject("Hello")
provider.send("loadDataRepresentationForTypeIdentifier:completionHandler:",
  "public.utf8-plain-text", (data: Uint8Array | null, error: import("Foundation").NSError | null) => {
    if (error) console.error(error.send("localizedDescription"))
    else console.log(data?.length)
  })
```

On Mac, NSWorkspace also supports openURL:configuration:completionHandler: and openApplicationAtURL:configuration:completionHandler: with a nullable running application and error. A matching bound FFI Block receives native proxies and also needs C runtime access. Other selectors without built-in adapters accept an explicit FFI Block signature. See the FFI guide. Temporary file URLs cannot be deferred generically.

## Bind a protocol in a script or page

Import bindDelegate from AppKit or UIKit and grant objcRuntime access. Supply a native instance, a writable weak property, its protocol and full selectors. Existing page delegate and dataSource assignments continue to work.

```ts
const unbind = bindDelegate(player, "delegate", "AVAudioPlayerDelegate", {
  "audioPlayerDidFinishPlaying:successfully:": (sender, success) => {
    console.log(sender === player, success)
  }
})
// Call unbind() when finished.
```

Implement all required methods. An occupied property rejects the binding. Repeated unbind calls are safe and clear only this target. Closing the owning page or script also detaches it. View methods with a result must return a native value synchronously on the main thread. Void methods with supported value or object arguments can be delivered from a worker to the main thread. Arguments are retained until delivery. Pointers, nested Blocks and non-weak properties are unsupported.

## Media time

With AVFoundation loaded, `getClass("NSValue").send("valueWithCMTimeRange:", range)` boxes a time range. Send `CMTimeRangeValue` to the result to read start and duration. For a single time use valueWithCMTime: and CMTimeValue. The fields match CMTime and CMTimeRange in FFI.

## Temporary objects

Import createObjectScope and getClass from UIKit or AppKit. Long-running scripts can release newly created proxies in batches.

```ts
const scope = createObjectScope()
try {
  const count = scope.run(() => {
    const workspace = getClass("NSWorkspace").send<import("Foundation").NSObject>("sharedWorkspace")
    return workspace.send<number>("valueForKeyPath:", "runningApplications.@count")
  })
  console.log(count)
} finally { scope.dispose() }
```

run covers synchronous work. Async FFI callbacks bound inside the scope restore it on delivery. Keep the scope alive while waiting and reenter with run after await. Inside run, call scope.keep(value) to promote a new proxy to its parent and use the returned object. Existing parent objects are reused. Closing a scope invalidates new proxies left inside it. Closing a page closes its child scopes.

## Declare native methods

For synchronous autoreleasing object outputs documented by the SDK, pass an explicit objectOut slot to send. Each call clears the slot first. Use read() afterwards. Use a separate slot per argument. Deferred writes and inout parameters are unsupported.

```ts
import { declareMethod, objectOut, getClass } from "AppKit"
import { cfType, defineFunction, borrowed, loadFramework, type CFReference, type OpaqueCF } from "FFI"

loadFramework("MapKit")
const decoder = new (getClass("MKGeoJSONDecoder"))()
const error = objectOut({ className: "NSError", ownership: "autoreleasing" })
decoder.send("geoJSONObjectsWithData:error:", new Uint8Array([123]), error)
console.log(error.read()?.send("code"))

const image = cfType(defineFunction("CGImageGetTypeID", {
  framework: "CoreGraphics", returns: "size_t", parameters: []
})())
const ref = { type: borrowed(image), encoding: "^{CGImage=}" }
const getImage = declareMethod<CFReference<OpaqueCF> | null>({ selector: "CGImage", returns: ref })
const fromImage = declareMethod({ selector: "initWithCGImage:", parameters: [ref] })
// getImage(bitmap) and fromImage(getClass("NSBitmapImageRep"), handle)
```

declareMethod returns a function taking an instance or class proxy first. Pass a class for initializers. Use null for ordinary parameters. Managed CF references require both ObjC and FFI access. Verify the exact opaque pointer encoding with methodSignature and declare the actual CF type and ownership from the SDK. Use borrowed for inputs, borrowed for +0 results and owned for +1 results. Call dispose() on returned references when done. Encoding checks cannot establish type identity or ownership on their own.

## Standalone protocol objects

Call createProtocol(name, handlers, options) from UIKit or AppKit and pass the returned object property as an ordinary native argument. Use full selectors for handlers. Pass the same object when adding and removing it. Call dispose() after removal and completion of in-flight calls. Create the registration directly in its owning scope.

Handlers run synchronously on the main thread by default. Use delivery: "async" only for deferrable void notifications. Use scope: "callback" to release temporary proxies after each notification. Key options by selector and supply CF descriptors in parameters. When protocol metadata exists, required methods are checked. Without metadata supply returns and every argument encoding from the public declaration, for example { returns: "v", parameters: ["@", sampleRef, "q"] }. Missing required methods cannot be detected in that case. Incorrect signatures may crash the host.

## Preview event delivery

For a notification selector in createProtocol, use { delivery: "async", scope: "callback", capacity: 1, overflow: "dropOldest" }. Native code retains borrowed CF samples before scheduling delivery. Check sample and renderer readiness inside the callback and pass the managed reference directly to the enqueue method created by declareMethod. Temporary references expire on return. Stop capture and remove the output before disposing the proxy and queue.

### Shared struct layouts

Use `{ encoding, type }` for parameters and results of `declareMethod`, and for parameters and synchronous `returnLayout` in `createProtocol`. Build the type in native field order with FFI’s `defineStruct`. Nested layouts are supported. Both ObjC Runtime and FFI permissions are required.

For example, `const point = { encoding: "{CGPoint=dd}", type: defineStruct({ x: "double", y: "double" }) }`. The bridge checks the method encoding, field types and natural layout. Only verifiable by-value structs are supported. Bitfields, unions and packed layouts are excluded.

### Dynamic view subclasses

`defineSubclass(base, overrides)` returns a factory. Each call to the factory creates an instance with the default initializer and requires ObjC Runtime access. Choose UIView on iOS, NSView on Mac, or a public subclass that supports subclassing and default initialization. Only existing instance methods with no explicit arguments and a void or BOOL result are supported. NSObject methods, initializers, ownership, destruction and forwarding methods are excluded.

```ts
import { defineSubclass } from "AppKit"

const makeView = defineSubclass("NSView", {
  isFlipped() { return true },
  layout(self, callSuper) {
    callSuper()
    console.log(self.send("frame"))
  }
})
const view = makeView()
try {
  view.object.send("layout")
} finally {
  view.dispose()
}
```

Handlers run synchronously on the main thread. Return a boolean for BOOL methods. Calling `callSuper()` runs the parent implementation once and reuses the result for subsequent calls in that invocation. The function expires when the handler returns. Handler exceptions are reported and the parent implementation supplies the fallback. Background calls, same-method reentry, disposal and script exit bypass JS and use the parent implementation.

The same base, selectors and encodings share a runtime class for the life of the process. Bindings belong to individual instances. Remove a view from its native hierarchy before calling `dispose()` to detach its binding. Closing its scope also detaches it.

## Mount native content in JSX

In a local interactive page, create a UIView with UIKit on iOS or an NSView with AppKit on Mac. Both platforms accept standalone CALayer instances. Mac menu bar scripts also support mounting. Call `createViewMount` in its owning scope. This requires ObjC Runtime permission. Keep the mount outside the render function and pass it to `NativeView` from `scripting`. The component has no children and the container sizes the content.

```tsx
import { NativeView, Navigation, VStack, Text } from "scripting"
import { createViewMount, getClass } from "AppKit"

async function edit() {
  const field = new (getClass("NSTextField"))()
  field.send("setAccessibilityLabel:", "Name")
  const mount = createViewMount(field)
  try {
    await Navigation.present(
      <VStack>
        <Text>Name</Text>
        <NativeView mount={mount} frame={{ width: 240, height: 28 }} />
      </VStack>
    )
    return field.send<string>("stringValue")
  } finally {
    mount.dispose()
  }
}
```

One object can occupy one position at a time. Use an object without a parent view, window or superlayer. Native controls keep their interaction and accessibility semantics. Label meaningful layers and use accessibilityHidden for decoration. Update the original object directly. Switching mounts replaces the content. A temporary unmount allows reuse. Calling `mount.dispose()`, closing the owning scope or exiting the script ends registration. Detaching a preview does not stop an external capture.

On iOS, use the same JSX component to mount a text field.

```tsx
import { NativeView, Navigation } from "scripting"
import { createViewMount, getClass } from "UIKit"

async function editName() {
  const field = new (getClass("UITextField"))()
  field.send("setAccessibilityLabel:", "Name")
  const mount = createViewMount(field)
  try {
    await Navigation.present(<NativeView mount={mount} frame={{ width: 240, height: 44 }} />)
    return field.send<string | null>("text")
  } finally {
    mount.dispose()
  }
}
```

## Register native cleanup

Call `manageCleanup(stream, { close: "close" })` before opening a script-created NSStream. Call `await life.close()` when finished. Repeated calls are safe. On Mac, NSWindow and NSPanel also support cleanup. Set releasedWhenClosed to false and register before showing the window.

```ts
import { getClass, manageCleanup } from "AppKit"

const panel = getClass("NSPanel").alloc().initWithContentRect_styleMask_backing_defer(
  { x: 100, y: 100, width: 320, height: 180 }, 1, 2, false)
panel.send("setReleasedWhenClosed:", false)
const life = manageCleanup(panel, { close: "close" })
panel.send("orderFrontRegardless")
```

The asynchronous form also requires FFI permission. Use `createProtocol` for dedicated output and optional delegate objects, and `createSerialQueue` for a dedicated queue. This Mac example uses SCStream. The function takes an unstarted stream without an output, the object properties of the protocol registrations, and the queue.

```ts
import { manageCleanup } from "AppKit"
import type { NSObject } from "Foundation"
import type { DispatchQueue } from "FFI"

function manageOutput(stream: NSObject, output: NSObject, delegate: NSObject, queue: DispatchQueue) {
  return manageCleanup(stream, {
    registration: {
      add: "addStreamOutput:type:sampleHandlerQueue:error:",
      args: [output, 0, queue],
      remove: "removeStreamOutput:type:error:",
      removeArgs: [0, 1]
    },
    start: "startCaptureWithCompletionHandler:",
    stop: "stopCaptureWithCompletionHandler:",
    completion: "error",
    keepAlive: [delegate],
    drain: queue
  })
}
```

Call `await life.start()` on the result to add the output and start. Detach the preview before calling `await life.close()`. If startup is pending, the native host waits for its result, then stops as needed, removes the output and drains the queue asynchronously. Dispose the protocol registrations, queue and scope afterwards. Do not also issue the corresponding add, start, stop or remove calls manually.

Only paired methods with the shapes shown above are supported. Registration and removal return BOOL with NSError** outputs. removeArgs contains indices into the original arguments. Start and stop receive one-shot NSError completions. Closing the object scope or stopping the script from the host triggers cleanup. Failures report the affected step. A timeout does not confirm that capture stopped. Cleanup cannot be guaranteed after a process crash or a hard kill.
