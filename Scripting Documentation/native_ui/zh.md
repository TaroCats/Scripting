# 使用 UIKit 和 AppKit 展示原生页面

iPhone 和 iPad 使用 `UIKit`，Mac 使用 `AppKit`。模块名区分大小写。保留项目的 `index.tsx`，从对应模块导入控制器和控件即可。下方示例各自独立，选择与你的平台匹配的一个运行。

## iPhone 和 iPad

按钮第一次点按时更新计数，第二次点按时关闭页面。`present` 在页面关闭后完成，脚本随后返回最终计数。

```ts
import { UIViewController, UIButton, UIButtonType, UIControlState, present, dismiss } from "UIKit"
import { Script } from "scripting"

class CounterController extends UIViewController {
  count = 0

  override viewDidLoad() {
    super.viewDidLoad()
    const button = UIButton.buttonWithType(UIButtonType.system)
    button.frame = { x: 24, y: 96, width: 280, height: 56 }
    button.setTitle_forState("计数 0", UIControlState.normal)
    button.accessibilityHint = "点按两次后关闭"
    button.on("touchUpInside", () => {
      button.setTitle_forState("计数 " + ++this.count, UIControlState.normal)
      if (this.count === 2) dismiss(this)
    })
    this.view.addSubview(button)
  }
}

const page = new CounterController()
present(page).then(() => Script.exit(page.count))
```

## UIKit 多页面展示与导航

先判断希望用户怎样返回。

| 场景 | 写法 | 返回时的行为 |
| --- | --- | --- |
| 关闭第一页后再打开第二页 | 在异步函数中依次 `await present(first)` 和 `await present(second)` | 每个 Promise 都等到对应页面关闭才完成 |
| 在当前页上方打开新页面 | 在按钮事件中调用 `await this.present(detail, true)` | 新页面调用 `this.dismiss()`，下层页面继续使用原来的实例 |
| 沿导航栈进入详情 | `this.navigationController?.pushViewController(detail, true)` | 使用系统返回按钮、边缘返回手势或 `popViewControllerAnimated(true)` |

以下是一个独立的 iOS 主 App 示例，可直接放入 `index.tsx`。先打开全屏导航页，点「查看详情」后打开设置。设置面板可以在两档高度间拖动，点「完成」关闭。返回首页后点「关闭」结束脚本。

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
    this.addButton("完成", 56, () => this.dismiss(true))
  }
}

class Detail extends Page {
  override viewDidLoad() {
    super.viewDidLoad()
    this.title = "详情"
    this.addButton("打开设置", 144, () => {
      const settings = new Settings()
      settings.modalPresentationStyle = UIModalPresentationStyle.pageSheet
      settings.isModalInPresentation = true
      const sheet = settings.sheetPresentationController
      if (sheet) {
        sheet.detents = [Detent.medium(), Detent.large()]
        sheet.prefersGrabberVisible = true
      }
      this.present(settings, true).then(() => console.log("设置已关闭"))
    })
    this.addButton("返回", 208, () => {
      this.navigationController?.popViewControllerAnimated(true)
    })
  }
}

class Home extends Page {
  override viewDidLoad() {
    super.viewDidLoad()
    this.title = "首页"
    this.addButton("查看详情", 144, () => {
      this.navigationController?.pushViewController(new Detail(), true)
    })
    this.addButton("关闭", 208, () => this.dismiss(true))
  }
}

const nav = new UINavigationController(new Home())
nav.modalPresentationStyle = UIModalPresentationStyle.fullScreen
nav.modalTransitionStyle = UIModalTransitionStyle.crossDissolve
present(nav).then(() => Script.exit())
```

- 在展示前设置被展示控制器的 `modalPresentationStyle`。默认是 `pageSheet`。全屏用 `fullScreen`，也可选 `formSheet`、`overFullScreen` 或 `automatic`。展示整个导航栈时，配置导航控制器本身。
- `modalTransitionStyle` 可选 `coverVertical`、`flipHorizontal` 或 `crossDissolve`。系统会根据样式和可用空间调整显示。展示、关闭和导航方法的动画参数默认是 `true`，传 `false` 可跳过动画。
- 先选 Sheet 样式，再读取 `sheetPresentationController`，其他样式下可能是 `null`。高度从小到大排列。将 `isModalInPresentation` 设为 `true` 可禁止手势关闭，此时请保留可操作的关闭按钮。
- `navigationController` 指向所属导航栈，`topViewController` 是栈顶。只剩根页面时 Pop 返回 `null`。关闭整个导航栈使用 `dismiss()`。全屏覆盖页面也会触发下层的 `viewDidDisappear`，不要在此处直接结束脚本。
- 可用 `presentingViewController`、`presentedViewController` 查看展示关系，用 `parent`、`children` 查看包含关系。只返回当前脚本管理的控制器。内嵌入口由宿主指定大小，仅接收一个根页面。

## Mac

Mac 按钮使用 `action` 事件。主 App 中可以为窗口指定标题和尺寸，也可以只传控制器。嵌入式入口由宿主提供显示区域，请省略窗口选项。

```ts
import { NSViewController, NSButton, present, dismiss } from "AppKit"
import { Script } from "scripting"

class CounterController extends NSViewController {
  count = 0

  override viewDidLoad() {
    super.viewDidLoad()
    const button = new NSButton()
    button.frame = { x: 40, y: 54, width: 240, height: 42 }
    button.title = "计数 0"
    button.on("action", () => {
      button.title = "计数 " + ++this.count
      if (this.count === 2) dismiss(this)
    })
    this.view.addSubview(button)
  }
}

const page = new CounterController()
present(page, { title: "计数器", width: 320, height: 150 })
  .then(() => Script.exit(page.count))
```

## 页面与事件

- `scripting-ts eval` 可以直接导入本机的原生模块。例如在 iOS 上运行 `scripting-ts eval "import { Script } from 'scripting'; import { UISlider } from 'UIKit'; Script.exit(new UISlider().value)"`。在 Mac 上可改为从 `AppKit` 导入 `NSButton` 并读取 `new NSButton().title`。
- `scripting-ts project` 运行项目入口，`scripting-ts run` 运行指定文件。两者都可以在 iPhone 和 iPad 上导入 `UIKit`，在 Mac 上导入 `AppKit`。
- 使用 `scripting-ts preview_ui` 预览原生页面时，在入口 `.tsx` 中直接导入平台模块并调用 `present(...)`。预览 JSX 时继续默认导出组件，`--props` 传给该组件。
- 通过 `Script.run({ name: "Counter" })` 启动已授权的已安装项目时，子项目可以导入当前平台的原生模块。
- 聊天中的 `scripting-file` 卡片只渲染 SwiftUI。请在 `.tsx` 中默认导出 JSX 函数组件。文件卡片和纯文本 `scripting` 代码块都不加载原生模块。
- 每次展示都创建新的控制器。在 `viewDidLoad()` 中配置视图，通过 `this.view.addSubview(...)` 添加控件。
- `on` 返回解除绑定的函数。需要提前停止监听时调用它。页面关闭后，不要再使用页面内创建的控件。
- 其他支持原生页面的入口保留各自的参数、返回值和结束方式。`widget.tsx` 继续使用 JSX 构建 SwiftUI 小组件。其他入口也可以继续使用现有 JSX 写法。

## 把 Objective-C API 写成 TypeScript

看 Apple 文档时，选择 Objective-C 声明。方法名前的 `+` 表示在类上调用，`-` 表示在实例上调用。方法名连同冒号称为 selector，每个冒号对应一个参数。普通调用去掉末尾的冒号，把中间的冒号写成下划线，参数顺序保持不变。按编辑器提示区分属性和方法。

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
| `[button setTitle:@"OK"]`（Mac） | `button.title = "OK"` |
| `[view setFrame:NSMakeRect(8, 20, 160, 44)]`（Mac） | `view.frame = { x: 8, y: 20, width: 160, height: 44 }` |

- 只有提供无参初始化器的类才能使用 `new`。指定初始化器时把 `alloc()` 和 `initWith…` 连写。类工厂按声明直接调用。
- `nil` 对应 `null`，`BOOL` 对应布尔值，数字和字符串使用对应的 JS 值。数组和字符串键字典可以传数组和普通对象。`CGRect` 使用上表的四个字段，`CGPoint` 用 `{ x, y }`，`CGSize` 用 `{ width, height }`，`NSRange` 用 `{ location, length }`。
- 枚举和选项从同一模块导入。选项可以按位或组合，例如 `UIControlEvents.touchUpInside | UIControlEvents.valueChanged`。`on` 接受单个事件名字符串。

### Block 和代理

有回调参数的方法可以按类型提示传入函数。下面的辅助函数可在 UIKit 按钮事件中调用，例如 `fade(button)`。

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

对于支持的 `delegate` 或 `dataSource` 属性，可以赋值一个实现协议方法的对象，方法名同样按 selector 转换。用 TypeScript 声明检查必需方法和返回值。下面的函数在页面回调中调用，传入已经添加到视图的表格。需要同步返回行数或单元格的方法不能写成 `async`。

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

## 按名称获取类和调用方法

调用 `getClass`、显式 `.send()` 或使用未声明的类和成员，需要 `objcRuntime` 脚本权限。同步调用不会弹出授权框，未授权或已撤销时会抛出 `SCRIPT_API_ACCESS_DENIED`。用普通写法访问已声明的类和成员无需申请此权限。

从所在平台的模块导入 `getClass`。传入 Objective-C 运行时类名。对于已有声明的字面量类名，编辑器可以推断类型。类对象和实例都可以使用 `send(selector, ...args)`，此时保留完整 selector，包括末尾的冒号。方法名本身含下划线、与 JS 成员重名或无法推断属性时，使用这种写法。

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

类名来自变量时也能查询。下面在 Mac 上按名称创建一个 UUID 对象。`send<string>` 只是告诉 TypeScript 预期返回类型，不会把返回值强制转换为字符串。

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

## 读取 Objective-C 方法的错误出参

从平台模块导入 `objectOut`，把槽作为 `.send()` 的最后一个参数。先按原生方法的约定判断是否失败，再用 `slot.read()` 读取错误。槽可以复用，每次调用前都会清空。这里只需要 `objcRuntime`。

| 平台模块与槽 | 方法示例 | 读取结果 |
| --- | --- | --- |
| AppKit 或 UIKit 的 `objectOut("NSError")` | NSFileManager 的 `attributesOfItemAtPath:error:`、`contentsOfDirectoryAtPath:error:` | NSError 代理或 `null` |
| AppKit 的 `objectOut("NSDictionary")` | NSAppleScript 的 `compileAndReturnError:`、`executeAndReturnError:`、`executeAppleEvent:error:` | 错误字典快照或 `null` |
| AppKit 的 `objectOut("NSError")` | AUAudioUnit 的 `setDeviceID:error:`、AVAudioEngine 的 `startAndReturnError:` | NSError 代理或 `null` |

根据 Foundation、AppKit 或 UIKit、AVFAudio 的 SDK 声明识别末尾唯一的 `NSError **`。其余参数和返回类型也必须受支持。类方法、实例方法和初始化器均可用。例如 `getClass("NSRegularExpression").alloc().initWithPattern_options_error("[", 0, slot)` 会返回 `null` 并填入错误。请在复用槽前读取。未传槽的初始化器若初始化失败仍会抛出异常。普通对象指针不能充当错误槽。

在 Mac 上获得 `objcRuntime` 权限后，可以在引擎停止时指定音频设备。下面的例子沿用当前输出设备，启动静音的音频图后立即停止，不改变系统默认设备。两个方法都返回布尔值，返回 `false` 时应在复用槽之前读取错误。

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

下面的 Mac 示例在本地抛出错误并读取错误码 42。控制其他应用仍需获得 macOS 的自动化授权。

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

调用 C 函数时请改用 `FFI.objectOut`。它创建签名描述符，每次调用用 `.allocate()` 分配新槽，通过 `.value` 读取结果。两种槽不能互换。

## 在原生方法中使用 FFI

同时获得 `objcRuntime` 和 `cRuntime` 后，可以在主线程把当前运行中的实例传给声明了 `objc("类名")` 的 C 函数。对象返回值可以继续调用 `.send()`。对象所有权、CF 共享、Class 和 SEL 的写法见 FFI 指南。

### 用 Block 遍历数组

`NSArray` 的 `enumerateObjectsUsingBlock:` 接受下面这个固定签名的 FFI Block。这个 Mac 示例在第一个元素处停止。在 iPhone 或 iPad 上从 `UIKit` 导入 `getClass`。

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

`stop` 只在本次回调内有效。这里的数组遍历回调必须在主线程同步执行。C 函数指针和 Block 的调用约定不同，不能互换。

### 在 NSData 和字节缓冲区之间复制

`NSMutableData` 的 `appendBytes:length:` 从指针读取字节，`NSData` 的 `getBytes:length:` 将字节写入指针。两者都要求 `pointer("uint8_t")`，长度按字节计，不能超过源数据长度或目标缓冲区容量。在上例的双权限检查后运行以下片段。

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

## 排查调用错误

- `classNotFound` 表示运行时找不到类。核对平台、系统版本和类名大小写。
- `selectorNotFound` 表示接收者找不到方法。核对类方法与实例方法、拼写及冒号数量。
- `invalidArgument` 或 `unsupportedSignature` 时，检查参数和类型。使用固定参数及已支持的结构体和回调签名，避免可变参数、裸指针和手动内存管理。调用失败时可查看异常的 `code`、`selector` 和 `message`。

## 接收系统通知

使用 `center.send("addObserverForName:object:queue:usingBlock:", name, null, null, handler)` 返回的令牌调用 `center.send("removeObserver:", token)` 取消。事件排队回到原页面或脚本的主线程。通知代理只在回调期间可用，请立即读取所需字段。后台通知只接受无 userInfo 且发送者为空、字符串或数字的消息，其他消息会报 wrongThread。注销、页面关闭和退出使待处理通知失效，交付前重新检查权限。单个绑定最多积压 256 个事件，超限停止并报告 queueOverflow。

## 异步对象回调

在已授权的脚本中，下面的回调在原页面或脚本的主线程执行一次。成功时 data 为 Uint8Array，失败时读取 NSError。保持脚本运行到完成。

```ts
const provider = getClass("NSItemProvider").alloc().initWithObject("Hello")
provider.send("loadDataRepresentationForTypeIdentifier:completionHandler:",
  "public.utf8-plain-text", (data: Uint8Array | null, error: import("Foundation").NSError | null) => {
    if (error) console.error(error.send("localizedDescription"))
    else console.log(data?.length)
  })
```

Mac 还支持 NSWorkspace 的 openURL:configuration:completionHandler: 和 openApplicationAtURL:configuration:completionHandler:，回调接收运行中的应用和错误，两者均可能为空。可以改传对应的 FFI 绑定 Block，此时数据为原生代理，另需 C 运行时权限。没有预置适配的其他 selector 可以显式声明 FFI Block 签名，见 FFI 文档。临时文件 URL 不能通用延迟交付。

## 在普通脚本和页面中绑定协议

从 AppKit 或 UIKit 导入 bindDelegate 并获得 objcRuntime 授权。传入原生实例、可写弱引用属性名、对应协议名和完整 selector。已有的页面 delegate 和 dataSource 赋值写法继续可用。

```ts
const unbind = bindDelegate(player, "delegate", "AVAudioPlayerDelegate", {
  "audioPlayerDidFinishPlaying:successfully:": (sender, success) => {
    console.log(sender === player, success)
  }
})
// 不再需要时调用 unbind()
```

请实现所有必选方法。属性已有对象时绑定会失败。解绑函数可以重复调用，只清除本次设置的目标。关闭所属页面或脚本也会解绑。视图的同步返回方法必须在主线程返回原生值。后台调用仅延迟交付支持的 void 方法，值与对象参数保留到主线程处理。指针、嵌套 Block、非弱引用属性不支持。

## 媒体时间

加载 AVFoundation 后，`getClass("NSValue").send("valueWithCMTimeRange:", range)` 可装箱媒体时间范围。向结果发送 `CMTimeRangeValue` 即可取回 start 和 duration。单个时间使用 valueWithCMTime: 和 CMTimeValue。字段与 FFI 的 CMTime 和 CMTimeRange 相同。

## 临时对象

从 UIKit 或 AppKit 导入 createObjectScope 和 getClass。常驻脚本可以按批释放新产生的对象代理。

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

run 只覆盖同步执行。在作用域内绑定的异步 FFI 回调会恢复该作用域。等待期间保留作用域，await 后用 run 重新进入。在 run 中调用 scope.keep(value) 将新代理交给上一级，使用它返回的对象。父级已有的对象照常复用。关闭后新建且未保留的代理失效，页面关闭也会回收子作用域。

## 声明原生方法参数

对 SDK 标明的同步 autoreleasing 对象输出，可以把显式 objectOut 槽直接传给 send。每次调用前清空槽，调用后用 read() 读取。每个输出参数使用独立的槽。不支持原生延迟写入和 inout。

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

declareMethod 返回一个函数，首参是实例或类代理，初始化方法传类。parameters 中普通参数填 null。受管 CF 引用需要 ObjC 和 FFI 两项授权。使用 methodSignature 确认精确的不透明指针编码，按 SDK 声明真实 CF 类型和所有权。输入使用 borrowed，返回的 +0 用 borrowed，+1 用 owned。返回引用用完后 dispose()。编码匹配无法证明声明的类型和所有权正确。

## 独立协议对象

用 UIKit 或 AppKit 的 createProtocol(name, handlers, options) 创建协议对象，把返回值的 object 作为普通原生参数。handlers 使用完整 selector。注册和移除时传同一个 object，解除原生注册并等待在途调用结束后再调用 dispose()。在需要的作用域直接创建注册。

默认在主线程同步执行。仅对允许延迟的 void 通知使用 delivery: "async"，scope: "callback" 可在每次回调返回后清理临时代理。options 以 selector 为键，parameters 项可用 CF 描述符。协议有运行时记录时会核对必选方法。缺少记录时须按公开声明显式提供 returns 和每个参数的编码，比如 { returns: "v", parameters: ["@", sampleRef, "q"] }。此时无法自动检查缺失的必选方法，错误签名可能使应用崩溃。

## 预览事件的投递

createProtocol 的通知 selector 可设置 { delivery: "async", scope: "callback", capacity: 1, overflow: "dropOldest" }。原生侧会在入队前保留声明为借用的 CF 样本。回调内检查样本和渲染器状态，直接将受管引用传给 declareMethod 创建的入队方法。临时引用在回调返回后失效。停止采集后先移除输出，再释放代理和队列。

### 共享结构体布局

`declareMethod` 的参数和返回值、`createProtocol` 的参数和同步 `returnLayout` 接受 `{ encoding, type }`。用 FFI 的 `defineStruct` 按原生字段顺序定义 type，可嵌套。需要 ObjC Runtime 和 FFI 两项权限。

例如 `const point = { encoding: "{CGPoint=dd}", type: defineStruct({ x: "double", y: "double" }) }`。桥接层核对方法编码、字段类型及自然布局。只支持可验证的按值结构体，不支持位域、联合体或自定义压缩对齐。

### 动态视图子类

`defineSubclass(base, overrides)` 返回一个工厂。每次调用工厂都会用默认初始化器创建一个实例，需要 ObjC Runtime 权限。父类须为支持默认初始化及子类化的公开 UIView（iOS）或 NSView（Mac）类及其子类。只覆盖已存在、无显式参数、返回 void 或 BOOL 的实例方法。不能覆盖 NSObject 的基础方法、初始化、所有权、销毁及转发方法。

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

处理器在主线程同步执行。BOOL 方法须返回布尔值。调用 `callSuper()` 可执行父实现，同一次回调中重复调用会复用第一次的结果。回调结束后该函数失效。处理器抛错时报告错误，并使用父实现。后台线程、同一方法重入、解绑和脚本退出后直接使用父实现。

同一父类、方法集及编码共用运行时类，绑定按实例隔离。类保留到进程结束。先从原生界面移除视图，再调用 `dispose()` 解除绑定。作用域结束也会解除绑定。

## 在 JSX 中挂载原生视图

在本地交互式页面中，iOS 用 UIKit 创建 UIView，Mac 用 AppKit 创建 NSView。两端也可挂载独立的 CALayer。Mac 菜单栏脚本同样支持挂载。在对象所属作用域内调用 `createViewMount`。动态创建的对象需要 ObjC Runtime 权限。将返回的凭证保留到组件外，渲染时交给 `scripting` 的 `NativeView`。组件没有子节点，容器负责调整大小。

```tsx
import { NativeView, Navigation, VStack, Text } from "scripting"
import { createViewMount, getClass } from "AppKit"

async function edit() {
  const field = new (getClass("NSTextField"))()
  field.send("setAccessibilityLabel:", "名称")
  const mount = createViewMount(field)
  try {
    await Navigation.present(
      <VStack>
        <Text>名称</Text>
        <NativeView mount={mount} frame={{ width: 240, height: 28 }} />
      </VStack>
    )
    return field.send<string>("stringValue")
  } finally {
    mount.dispose()
  }
}
```

同一对象只能挂到一个位置，不要传入已有父视图、窗口或父图层的对象。原生控件保留自身交互和可访问性语义。为独立图层提供有意义的辅助功能标签，纯装饰画面可用 accessibilityHidden。更新画面时直接操作原对象。切换凭证会替换内容。组件卸载后可以重新挂载；`mount.dispose()`、所属作用域结束或脚本退出会永久解除登记。摘下画面不会停止外部采集。

iOS 上可以用同一个 JSX 组件挂载文本框。

```tsx
import { NativeView, Navigation } from "scripting"
import { createViewMount, getClass } from "UIKit"

async function editName() {
  const field = new (getClass("UITextField"))()
  field.send("setAccessibilityLabel:", "姓名")
  const mount = createViewMount(field)
  try {
    await Navigation.present(<NativeView mount={mount} frame={{ width: 240, height: 44 }} />)
    return field.send<string | null>("text")
  } finally {
    mount.dispose()
  }
}
```

## 登记原生资源的关闭动作

在打开脚本创建的 NSStream 之前调用 `manageCleanup(stream, { close: "close" })`，用完后调用 `await life.close()`，可重复调用。Mac 还支持 NSWindow 和 NSPanel，显示前先将 releasedWhenClosed 设为 false 并登记关闭动作。

```ts
import { getClass, manageCleanup } from "AppKit"

const panel = getClass("NSPanel").alloc().initWithContentRect_styleMask_backing_defer(
  { x: 100, y: 100, width: 320, height: 180 }, 1, 2, false)
panel.send("setReleasedWhenClosed:", false)
const life = manageCleanup(panel, { close: "close" })
panel.send("orderFrontRegardless")
```

异步形式还需 FFI 权限。使用 `createProtocol` 创建本次独占的输出对象及可选代理，用 `createSerialQueue` 创建专用队列。下面的 Mac 示例使用 SCStream。函数接收已创建、尚未添加输出或启动的流、协议代理的 object 属性和队列。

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

调用返回对象的 `await life.start()` 添加输出并启动。结束时先摘下预览，再 `await life.close()`。如启动还未完成，原生层等待启动结果，再按实际情况停止、移除输出并异步排空队列。随后可释放协议代理、队列和作用域。不要另行调用同一组 add、start、stop 和 remove。

仅支持示例中的成对方法形态。注册和移除返回 BOOL 并通过 NSError** 输出错误，removeArgs 为原参数下标，启动与停止接收一次性 NSError 完成回调。支持在所属对象作用域释放或宿主停止脚本时触发清理。关闭失败会报告相应步骤，超时不代表系统已停止。进程崩溃或被系统直接杀死时无法保证执行。

## 在 JSX 中创建原生控件

在本地交互页面中，iOS 使用 `UIViewRepresentable`，Mac 使用 `NSViewRepresentable`。通过模块预声明的类和初始化器创建独立视图、访问已声明成员和监听控件事件，无需 ObjC Runtime 权限。动态类、显式 selector 和动态协议仍按原权限检查。手动 `createViewMount` 也识别预声明构造的视图。

```tsx
import { UIViewRepresentable, useState } from "scripting"
import { UISlider } from "UIKit"

function Volume() {
  const [value, setValue] = useState(0.5)
  return <UIViewRepresentable
    makeUIView={() => {
      const slider = new UISlider()
      slider.accessibilityLabel = "音量"
      slider.on("valueChanged", () => setValue(slider.value))
      return slider
    }}
    updateUIView={slider => { slider.value = value }}
    sizeThatFits={proposal => ({ width: proposal.width ?? 200, height: 44 })}
  />
}
```

Mac 从 `AppKit` 导入 `NSSlider`，使用 `makeNSView`、`updateNSView` 和 `dismantleNSView`，事件为 `action`，值为 `doubleValue`。

每次挂载同步创建一个新视图。首次创建及后续更新都调用 update。保持相同组件身份即可复用实例。使用外层 hooks 管理状态，监听器捕获的可变值可通过 ref 读取。可选的 sizeThatFits 可能执行多次，未指定的维度为 undefined，返回 undefined 采用默认布局。不要在测量时写入状态。正常移除调用可选的 dismantle，组件负责解除监听。脚本强停时原生侧清理，不能依赖 JS 清理回调执行。

## 在 JSX 中嵌入控制器

在 iOS 中使用 `UIViewControllerRepresentable`。每次挂载都要返回新建的脚本控制器。根控制器由所在 JSX 节点管理，通过条件渲染移除，不能同时将它用于 present 或 push。

```tsx
import { UIViewControllerRepresentable } from "scripting"
import { UIViewController } from "UIKit"

class Detail extends UIViewController {}
function Section({ title }: { title: string }) {
  return <UIViewControllerRepresentable
    makeUIViewController={() => new Detail()}
    updateUIViewController={child => { child.title = title }}
    frame={{ height: 180 }}
  />
}
```

Mac 从 `AppKit` 导入 `NSViewController`，使用 `NSViewControllerRepresentable`、`makeNSViewController`、`updateNSViewController` 和 `dismantleNSViewController`。可在 viewDidLoad 中初始化子控件。两端均支持 sizeThatFits，参数依次为布局提议、控制器和上下文。保持同一节点身份会保留控制器实例，正常移除时执行可选的 dismantle 回调。不要手动调用出现和消失方法。

## 在原生页面中显示 JSX

在 iOS 上用 `UIHostingController` 把 JSX 作为子控制器嵌入。默认跟随父视图大小，也可以用 `attachTo(this, { frame })` 指定固定位置和尺寸。

```tsx
import { Button, useState } from "scripting"
import { UIViewController, UIHostingController, present } from "UIKit"

function Counter({ label }: { label: string }) {
  const [n, set] = useState(0)
  return <Button title={label + n} action={() => set(n + 1)} />
}
class Detail extends UIViewController {
  viewDidLoad() {
    const host = new UIHostingController(<Counter key="item" label="A " />)
    host.attachTo(this)
    host.rootView = <Counter key="item" label="B " />
  }
}
present(new Detail())
```

Mac 可以用 `NSHostingController` 按相同步骤挂接，或将 `NSHostingView` 直接加入视图层级。

```tsx
import { Text } from "scripting"
import { NSHostingView, NSViewController, present } from "AppKit"

class Inspector extends NSViewController {
  viewDidLoad() {
    const info = new NSHostingView(<Text>Details</Text>)
    info.frame = { x: 12, y: 12, width: 180, height: 40 }
    this.view.addSubview(info)
  }
}
present(new Inspector(), { title: "Inspector", width: 280, height: 140 })
```

每个宿主有独立的状态。给 `rootView` 赋新值时，保持组件类型和 key 可以保留状态，改变 key 会清理旧组件。控制器的 `view` 可用于布局。用 `detach()` 暂时摘下宿主，之后可在原页面重新挂接。用 `dispose()` 永久释放，重复调用安全。页面关闭时自动释放在该页创建的宿主。请在页面回调内创建宿主，避免跨页面移动。

## 在表格和集合视图中复用 JSX

iOS 先调用 `registerHostingCell` 注册托管单元，再在数据源方法中取出单元并设置 `contentConfiguration`。每个单元拥有独立的 JSX 根，即使共用同一个配置对象。赋值 `null` 可清空配置并释放内容，也可改用原生配置。

```tsx
import { Text } from "scripting"
import { UIViewController, UITableView, UITableViewStyle, UIHostingConfiguration,
  createHostingCollectionView, present, type UICollectionView, type NSIndexPath } from "UIKit"

const names = ["Mercury", "Venus", "Earth"]
class ListPage extends UIViewController {
  viewDidLoad() {
    const table = UITableView.alloc().initWithFrame_style(
      { x: 0, y: 0, width: 300, height: 180 }, UITableViewStyle.plain)
    const grid = createHostingCollectionView({ width: 128, height: 60 })
    grid.frame = { x: 0, y: 190, width: 300, height: 180 }
    table.registerHostingCell("row")
    grid.registerHostingCell("tile")
    table.dataSource = this
    grid.dataSource = this
    this.view.addSubview(table)
    this.view.addSubview(grid)
  }
  tableView_numberOfRowsInSection() { return names.length }
  collectionView_numberOfItemsInSection() { return names.length }
  tableView_cellForRowAtIndexPath(table: UITableView, path: NSIndexPath) {
    const cell = table.dequeueReusableCellWithIdentifier_forIndexPath("row", path)
    const name = names[path.row]
    cell.contentConfiguration = new UIHostingConfiguration(<Text>{name}</Text>, { key: name })
    return cell
  }
  collectionView_cellForItemAtIndexPath(grid: UICollectionView, path: NSIndexPath) {
    const cell = grid.dequeueReusableCellWithReuseIdentifier_forIndexPath("tile", path)
    const name = names[path.item]
    cell.contentConfiguration = new UIHostingConfiguration(<Text>{name}</Text>, { key: name })
    return cell
  }
}
present(new ListPage())
```

Mac 在表格代理中用 `makeHostingCell` 返回单元视图，在集合数据源中用 `makeHostingItem` 返回集合项。两端的 `createHostingCollectionView` 都使用流式布局，默认单元大小为 120 × 60 点。

```tsx
import { Text } from "scripting"
import { NSViewController, NSTableView, NSTableColumn, NSScrollView, present,
  createHostingCollectionView, type NSCollectionView, type NSIndexPath } from "AppKit"

const names = ["Mercury", "Venus", "Earth"]
class ListPage extends NSViewController {
  viewDidLoad() {
    const table = new NSTableView()
    table.addTableColumn(NSTableColumn.alloc().initWithIdentifier("name"))
    table.delegate = this
    const grid = createHostingCollectionView({ width: 128, height: 44 })
    for (const [i, view] of [table, grid].entries()) {
      const scroll = new NSScrollView()
      scroll.frame = { x: i * 180, y: 0, width: 178, height: 160 }
      view.frame = { x: 0, y: 0, width: 178, height: 160 }
      scroll.documentView = view
      this.view.addSubview(scroll)
      view.dataSource = this
      view.reloadData()
    }
  }
  numberOfRowsInTableView() { return names.length }
  collectionView_numberOfItemsInSection() { return names.length }
  tableView_viewForTableColumn_row(table: NSTableView, column: NSTableColumn | null, row: number) {
    const name = names[row]
    return table.makeHostingCell("row", <Text>{name}</Text>, { key: name })
  }
  collectionView_itemForRepresentedObjectAtIndexPath(grid: NSCollectionView, path: NSIndexPath) {
    const name = names[path.item]
    return grid.makeHostingItem("tile", path, <Text>{name}</Text>, { key: name })
  }
}
present(new ListPage(), { title: "Planets", width: 360, height: 160 })
```

复用标识表示容器种类，`key` 标识数据条目。给同一单元重新赋值时，优先使用选项里的 key，其次使用 JSX 元素的 key。如果两个都没有，每次都会重置。组件类型和 key 相同且尚未准备复用时保留状态。复用、换条目或关闭页面时清理旧组件。跨单元保存的状态请放在外部数据模型中。托管单元回调中的 `NSIndexPath` 只在本次调用期间使用，异步操作请先保存条目 ID。
