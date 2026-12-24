# 在 TypeScript 中调用 C 函数

在支持的脚本环境中，从大写的 `FFI` 模块导入函数。实际可调用的框架和函数取决于设备、系统版本与授权。C 函数按名称和原型绑定。Objective-C 类与方法仍通过 `UIKit` 或 `AppKit` 的 `getClass` 和 `.send()` 调用。

## 第一次调用

将下面的代码放进项目的 `index.tsx`。也可以在 Agent 的 `scripting-ts eval` 中执行。请在主线程首次导入 `FFI`。Widget、聊天文件卡片和纯文本代码块不加载此模块。

```ts
import { Script } from "scripting"
import { defineFunction, out } from "FFI"

async function main() {
  const grants = await Script.requestAccess(["cRuntime"])
  if (!grants.includes("cRuntime")) return

  const hypot = defineFunction("hypot", {
    returns: "double",
    parameters: ["double", "double"]
  })
  const whole = out("double")
  const modf = defineFunction("modf", {
    returns: "double",
    parameters: ["double", whole]
  })
  const slot = whole.allocate()
  const fraction = modf(3.25, slot)
  const distance = await Thread.runInBackground(() => hypot(3, 4))
  console.log(distance, slot.value, fraction) // 5, 3, 0.25
}

main().catch(console.error).finally(() => Script.exit())
```

FFI 在调用线程同步执行。对于允许后台调用的 C 函数，可将一批操作放在同一个 `Thread.runInBackground` 同步闭包中，返回数据后再更新 UI。要求主线程的系统函数、绑定和释放回调、传入回调或 Block 的调用（包括排序比较器）请留在主线程。

也可以在脚本清单中声明并取得 `cRuntime`。每个脚本都需要明确授权，`objcRuntime` 不包含它。撤销后再次调用已绑定的函数也会抛出 `SCRIPT_API_ACCESS_DENIED`。同步操作不会弹出申请框。`Script.run()` 启动的脚本使用自己的权限。

## 从 C 原型映射到 TypeScript

已有函数的重载提供原型补全和签名校验。也可以自行声明其他导出函数。按 C 原型顺序填写参数，无参数时写 `parameters: []`。不支持签名字符串、裸地址或可变参数。

## 自行声明函数

在上例获得授权后，可直接绑定其他函数。省略 `framework` 会查找当前进程可见的符号。也可以指定系统框架名或 `"System"`，不要填写文件路径。

```ts
const log1p = defineFunction("log1p", {
  returns: "double",
  parameters: ["double"]
})
console.log(log1p(1)) // 0.6931471805599453

const getHeight = defineFunction("CGRectGetHeight", {
  framework: "CoreGraphics",
  returns: "CGFloat",
  parameters: ["CGRect"]
})
console.log(getHeight({ x: 0, y: 0, width: 100, height: 200 })) // 200
```

TypeScript 按声明推导调用类型。请对照原生头文件确认真实原型，尤其是整数宽度、浮点数和指针。即使同为 JS 的 `number`，把 C 的 `double` 写成 `int` 也可能让应用崩溃。每个函数最多接受 8 个参数。同一运行中，同一框架和名称不能绑定冲突的签名。

下表包含内置原型的专用映射。自声明函数可使用 `out("int")`、`out("double")` 和 `out("CGRect")`。IOKit 字典输出槽和排序比较器只适用于对应的内置函数。其他函数请按下面的指针、引用和回调规则声明。

| C 类型或约定 | 声明与调用 |
| --- | --- |
| `double`、`CGFloat`、`int`、`size_t` | 使用对应类型名，调用时传 number。整数必须在目标类型和 JS 安全整数范围内 |
| `const char *` | 声明为 `"cstring"`，传不含 NUL 的字符串。`strlen` 返回 UTF-8 字节数 |
| `double *`、`int *`、`CGRect *`、`CFMutableDictionaryRef *` 输出 | 声明用 `out(类型名)`，调用时传新分配的槽。写入成功后读取 `.value`，下次调用分配新槽 |
| `CGRect`、`CGPoint`、`NSRange`、`CGAffineTransform` | 传与 UIKit 和 AppKit 相同形状的对象。矩形用 `{ x, y, width, height }` |
| `NSString`、`CFStringRef` | 前者使用 JS 字符串。后者是需要释放的引用，创建时只接受默认分配器 `null` 和 UTF-8 编码 `0x08000100` |
| 句柄或 CF 引用 | 原生空值返回 `null`。持有者在 `finally` 中调用 `dispose()`。已转移的引用不能再次使用 |

以下片段放在上例授权成功后运行，按需补充文件顶部的导入。

```ts
const inset = defineFunction("CGRectInset", {
  returns: "CGRect",
  parameters: ["CGRect", "CGFloat", "CGFloat"]
})
console.log(inset({ x: 1, y: 2, width: 10, height: 14 }, 2, 3))
// { x: 3, y: 5, width: 6, height: 8 }
```

## 缓冲区与同步回调

在文件顶部再从 `FFI` 导入 `buffer`。长度为 1 到 1048576 字节。读写偏移量从 0 开始。`qsort` 使用 `"Comparator"`，`qsort_b` 使用 `"ComparatorBlock"`。两者只支持单字节元素。比较函数接收两个字节值，返回负整数、0 或正整数。回调只在本次调用内同步执行。

```ts
const sort = defineFunction("qsort", {
  returns: "void",
  parameters: ["buffer", "size_t", "size_t", "Comparator"]
})
const bytes = buffer(4)
try {
  bytes.write(0, [7, 4, 1, 5])
  sort(bytes, 4, 1, (a, b) => a - b)
  console.log(bytes.read(0, 4)) // [1, 4, 5, 7]
} finally {
  bytes.dispose()
}
```

## 读取系统允许访问的硬件属性

再导入 `kIOMainPortDefault`，在授权后调用下面的函数。匹配服务会消耗匹配字典，即使没有找到服务也是如此。属性字典的 `get` 只读取数值和布尔值，缺少键时返回 `undefined`。不要把缺失的值当成 0，也不要假定温度的单位。真机可能返回空服务或缺少所需字段，模拟器可能读到 Mac 的数据。

```ts
function readVoltage() {
  const match = defineFunction("IOServiceMatching", {
    returns: "CFMutableDictionaryRef", parameters: ["cstring"]
  })
  const find = defineFunction("IOServiceGetMatchingService", {
    returns: "io_service_t", parameters: ["mach_port_t", "CFDictionaryRef"]
  })
  const output = out("CFMutableDictionaryRef")
  const copy = defineFunction("IORegistryEntryCreateCFProperties", {
    returns: "kern_return_t",
    parameters: ["io_registry_entry_t", output, "CFAllocatorRef", "IOOptionBits"]
  })
  const matching = match("IOPMPowerSource")
  if (!matching) throw Error("Missing matching dictionary")
  const service = find(kIOMainPortDefault, matching)
  if (!service) throw Error("No matching service")
  try {
    const slot = output.allocate()
    const status = copy(service, slot, null, 0)
    if (status !== 0) throw Error("IOKit status " + status)
    const properties = slot.value
    try {
      return properties.get("Voltage")
    } finally {
      properties.dispose()
    }
  } finally {
    service.dispose()
  }
}

console.log(readVoltage())
```

## 自定义结构体和指针

以下示例放在授权后运行。在顶部从 `FFI` 补充导入 `defineStruct`、`pointer`、`borrowed`、`owned`、`defineHandle` 和 `consumed`。

`defineStruct` 按字段声明顺序计算原生大小与对齐，可嵌套按值结构体。用原生头文件的顺序和字段宽度声明，不支持位域、联合体或自定义打包。使用非数字字段名。通过 `size` 和 `alignment` 查看字节大小与对齐要求。

```ts
const DivResult = defineStruct({ quot: "int", rem: "int" })
const divide = defineFunction("div", {
  returns: DivResult,
  parameters: ["int", "int"]
})
const parts = divide(19, 4)
console.log(parts.quot, parts.rem) // 4, 3

const bytes8 = pointer("uint8_t")
const data = bytes8.allocate(4)
try {
  data.write(0, 65)
  data.write(1, 66)
  const search = defineFunction("memchr", {
    returns: borrowed(bytes8, { count: 1, owner: 0 }),
    parameters: [bytes8, "int", "size_t"]
  })
  const found = search(data, 66, data.length)
  console.log(found?.read()) // 66
  found?.dispose()
} finally {
  data.dispose()
}
```

`pointer(T).allocate(count)` 分配清零的连续元素，省略数量时分配一个元素，每次最多 1 MiB。下标从 0 开始。`read(index)`、`write(index, value)` 和 `copyFrom(source, count)` 以元素为单位。向 C 函数传长度时按原型区分字节数和元素数，宿主无法验证 C 函数在内部如何使用传入的指针。

- `borrowed(pointerType, { count, owner: 0 })` 表示借用第一个参数的内存，父指针释放后视图也失效。只有指向长期有效的静态存储时才省略 owner。
- `owned(pointerType, { count, release: "free" })` 表示调用方持有返回内存。使用与原生分配方式匹配的释放函数。空指针返回 `null`。
- 返回的元素数量由开发者根据原生契约填写。不能把地址数字当作指针。

## Core Foundation 和资源所有权

```ts
const chars = pointer("uint8_t")
const makeString = defineFunction("CFStringCreateWithBytes", {
  framework: "CoreFoundation",
  returns: owned("CFStringRef"),
  parameters: ["CFAllocatorRef", chars, "CFIndex", "uint32_t", "bool"]
})
const input = chars.allocate(2)
try {
  input.write(0, 72)
  input.write(1, 105)
  const title = makeString(null, input, input.length, 0x08000100, false)
  try {
    console.log(title?.toJS()) // Hi
  } finally {
    title?.dispose()
  }
} finally {
  input.dispose()
}
```

`owned("CFStringRef")` 接收原生函数交给调用方的一份引用。`borrowed("CFStringRef")` 用作返回值时，宿主会额外持有一份引用。两者都应在用完后调用 `dispose()`。`toJS()` 仅用于能表示为属性列表的值。传参时，普通借用会保留持有者，`consumed(T)` 在进入原生函数时移交资源，之后不能复用或再次转交。

```ts
const allocation = defineHandle({ type: "pointer", release: "free" })
const allocate = defineFunction("malloc", {
  returns: allocation, parameters: ["size_t"]
})
const release = defineFunction("free", {
  returns: "void", parameters: [consumed(allocation)]
})
const handle = allocate(16)
if (handle) release(handle)
```

`defineHandle` 适用于以空指针或 0 表示无效值的指针和 uint32_t 句柄。提供单参数释放函数名，可指定 `framework`，`releaseReturns` 支持 `"void"`（默认）和 `"int"`（0 表示成功）。通常直接调用 `handle.dispose()` 即可，示例通过 `consumed` 显式移交给释放函数。脚本退出会清理仍由它持有的资源。

## 在 C 函数中使用 Objective-C 对象

在绑定含对象的函数前，先导入当前平台的模块（Mac 用 `AppKit`，iPhone 和 iPad 用 `UIKit`），并确认脚本同时获得 `objcRuntime` 和 `cRuntime`。在主线程绑定和调用，勿放入 `Thread.runInBackground`。下面的 Mac 示例把按钮传给 AppKit 的 C 函数。返回同一个实例时，可以用 `===` 确认代理身份。

```ts
import { Script } from "scripting"
import { getClass } from "AppKit"
import { borrowed, defineFunction, objc } from "FFI"

async function main() {
  const grants = await Script.requestAccess(["objcRuntime", "cRuntime"])
  if (!grants.includes("objcRuntime") || !grants.includes("cRuntime")) return

  const ancestor = defineFunction("NSAccessibilityUnignoredAncestor", {
    framework: "AppKit",
    returns: borrowed(objc("NSObject")),
    parameters: [objc("NSObject")]
  })
  const button = new (getClass("NSButton"))()
  button.send("setAccessibilityElement:", true)
  const element = ancestor(button)
  console.log(element === button, element?.send("description"))
}

main().catch(console.error).finally(() => Script.exit())
```

| 原生签名 | FFI 声明与用法 |
| --- | --- |
| 实例入参 | `objc("类名")` 在调用期间借用非空实例，接受子类。传当前运行中的对象代理。页面创建的代理只能在该页面有效的调用范围内使用 |
| 按地址传入对象 | `objcIn("CATapDescription")` 借用一个非空对象，把保存该对象指针的临时槽的地址传给 C。只能作为 `int32_t (..., uint32_t byteCount, const void *)` 的末参，长度必须等于一个对象指针的大小（64 位为 8）。仅限同步读取，不能写入或保存该地址 |
| Audio Unit 计量 | `audioUnit` 从当前运行的 `AUAudioUnitV2Bridge` 代理借用底层单元。仅用于下方两个 AudioToolbox 调用，无需手动释放单元 |
| 对象返回值 | 按原生所有权约定选择 `borrowed(objc("NSURL"))`（+0，宿主持有）或 `owned(objc("NSURL"))`（+1，宿主接管）。结果为代理或 `null`，由页面或脚本管理，无需手动释放 |
| 对象输出参数，例如 `NSError **` | 从 `FFI` 导入 `objectOut`。将 `const errorOut = objectOut(borrowed(objc("NSError")))` 中的 `errorOut` 放入 `parameters`，每次调用传入新的 `errorOut.allocate()` 槽，调用后读取槽的 `.value`。原生转移所有权时改用 `owned` |
| `Class` 和 `SEL` | 从 `FFI` 导入 `objcClass` 和 `selector` 作为签名类型。前者传 `getClass(...)` 返回的类代理，后者传完整方法名，如 `"setObject:forKey:"`。返回空值时得到 `null` |
| `NSString *` 值 | 自声明函数可用 `"NSString"` 接收 JS 字符串，返回 JS 字符串或 `null`。需要保留原生对象身份时使用对象签名 |

例如 Mac 上的 `AudioHardwareCreateProcessTap` 接收 `CATapDescription *` 和 `AudioObjectID *`。声明 `parameters: [objc("CATapDescription"), pointer("uint32_t")]` 和 `returns: "int32_t"`。把描述对象传给 `borrowed("CFTypeRef")` 会在进入系统函数前触发 `invalidHandle`。成功创建的 Tap 需要用 `AudioHardwareDestroyProcessTap` 销毁，释放输出槽只会释放槽本身。

### 在 Mac 上读取混音器输入电平

例如，用 `AudioObjectSetPropertyData` 更新自己创建的 Tap 时，最后两个参数类型是 `"uint32_t", objcIn("CATapDescription")`，调用时传 `8, description`。创建 Tap 时仍传 `objc("CATapDescription")`。

下面的函数接收已启动的 `AVAudioMixerNode` 代理。只支持通过 `AudioUnitSetProperty` 设置计量模式（3007）和通过 `AudioUnitGetParameter` 读取 Float32 参数。启用计量后等待音频渲染，再从脚本定时器读取输入总线 0 的增益前电平。左右声道参数分别是 1000 和 1001。静音读数无法单独证明系统拒绝了录制权限。

```ts
import { audioUnit, defineFunction, pointer } from "FFI"
import type { NSObject } from "Foundation"

function enableMeter(mixer: NSObject) {
  const unit = mixer.send<NSObject>("AUAudioUnit")
  const u32 = pointer("uint32_t"), f32 = pointer("float")
  const api = { framework: "AudioToolbox", returns: "int32_t" } as const
  const set = defineFunction("AudioUnitSetProperty", { ...api,
    parameters: [audioUnit, "uint32_t", "uint32_t", "uint32_t", u32, "uint32_t"] })
  const get = defineFunction("AudioUnitGetParameter", { ...api,
    parameters: [audioUnit, "uint32_t", "uint32_t", "uint32_t", f32] })
  const flag = u32.allocate()
  try {
    flag.write(0, 1)
    const status = set(unit, 3007, 1, 0, flag, 4)
    if (status) throw Error("AudioUnitSetProperty " + status)
  } finally { flag.dispose() }
  return (channel: 0 | 1) => {
    const value = f32.allocate()
    try {
      const status = get(unit, 1000 + channel, 1, 0, value)
      if (status) throw Error("AudioUnitGetParameter " + status)
      return value.read()
    } finally { value.dispose() }
  }
}
```

### 与 Core Foundation 共享实例

`asCF` 和 `asObjC` 共享原生实例。下面的例子从 Objective-C 添加一项，再从 Core Foundation 清空字典。将导入语句放在文件顶部，在上例的双权限检查后运行其余代码。

```ts
import { asCF, asObjC } from "FFI"

const dictionary = new (getClass("NSMutableDictionary"))()
const clear = defineFunction("CFDictionaryRemoveAllValues", {
  framework: "CoreFoundation",
  returns: "void",
  parameters: [borrowed("CFMutableDictionaryRef")]
})
const ref = asCF(dictionary, "CFMutableDictionaryRef")
try {
  dictionary.send("setObject:forKey:", 3, "volume")
  console.log(asObjC(ref, "NSMutableDictionary") === dictionary) // true
  clear(ref)
  console.log(dictionary.send("count")) // 0
} finally {
  ref.dispose()
}
```

支持下列类型。选择与引用声明匹配的类名。不能将只读引用升级为可变引用，也不能通过 `CFTypeRef` 任意转换。用完后释放 `asCF` 返回的引用，原对象代理仍按自身作用域存活。只需要 JS 属性列表值时可用 `ref.toJS()`。

| Core Foundation | Objective-C |
| --- | --- |
| `CFStringRef` | `NSString` |
| `CFNumberRef` | `NSNumber` |
| `CFDataRef` | `NSData` |
| `CFArrayRef` | `NSArray` |
| `CFDictionaryRef` | `NSDictionary` |
| `CFMutableDictionaryRef` | `NSMutableDictionary` |
| `CFURLRef` | `NSURL` |
| `CFDateRef` | `NSDate` |
| `CFErrorRef` | `NSError` |
| `CFSetRef` | `NSSet` |
| `CFMutableDataRef` | `NSMutableData` |
| `CFMutableArrayRef` | `NSMutableArray` |

## C 函数指针和 Objective-C Block

从 `FFI` 导入 `callback`、`block`、`pointer`、`borrowed` 和 `defineFunction`。下面两个函数都在有序的 C 数组中查找 7。`bsearch` 接收 C 函数指针，`bsearch_b` 接收 Block。两者的比较逻辑相同，调用约定不同。数组元素是 4 字节的 `int`，比较器的两个指针都指向有效元素。

```ts
const intPtr = pointer("int")
const signature = { returns: "int", parameters: [intPtr, intPtr] } as const
const compare = callback(signature)
const compareBlock = block(signature)
const match = borrowed(intPtr, { count: 1, owner: 1 })
const searchArgs = [intPtr, intPtr, "size_t", "size_t"] as const
const findC = defineFunction("bsearch", {
  returns: match, parameters: [...searchArgs, compare]
})
const findBlock = defineFunction("bsearch_b", {
  returns: match, parameters: [...searchArgs, compareBlock]
})

const key = intPtr.allocate()
const sorted = intPtr.allocate(3)
const bound = compareBlock.bind((a, b) => Math.sign(a!.read() - b!.read()))
try {
  key.write(0, 7)
  sorted.write(0, 2)
  sorted.write(1, 7)
  sorted.write(2, 9)
  const x = findC(key, sorted, sorted.length, 4,
    (a, b) => Math.sign(a!.read() - b!.read()))
  const y = findBlock(key, sorted, sorted.length, 4, bound)
  console.log(x?.read(), y?.read()) // 7, 7
  x?.dispose()
  y?.dispose()
} finally {
  bound.dispose()
  key.dispose()
  sorted.dispose()
}
```

- 回调最多声明 8 个参数。参数可用标量、按值结构体、`objc("类名")` 或 `pointer(T)`。指针参数可能是 `null`，非空时只在本次回调内提供一个元素的视图。需要保留数据时，在回调内调用 `read()` 保存值。返回类型可用 `void`、标量或按值结构体。需要返回值时必须同步返回。
- **同步使用**时可以直接传入 JS 函数，原生调用返回时失效。回调中抛出的异常会在原生调用返回后传给调用者。
- **含对象参数的回调**收到对象代理或 `null`，需要两项权限，默认在主线程同步执行。异步投递规则见下文。数组遍历示例见 UIKit 和 AppKit 指南。
- **延迟使用值参数回调或多次同步调用**时先通过 `bind(fn)` 创建绑定。让脚本保持运行。停止时先用对应原生 API 注销回调，等所有在途调用结束，再 `dispose()` 并退出脚本。C 函数指针没有通用注销方式，提前释放后原生代码若再次调用它，应用可能崩溃。原生已复制的 Block 在绑定释放后不会再调用 JS。
- 原生回调中的 JS 在主线程执行。除显式异步投递外，原生后台线程只能通知已绑定、返回 `void` 且参数仅含标量或按值结构体的回调，参数复制后排到主线程。其他后台回调会报 `wrongThread`。原生环境不能建立回调时会报 `callbackUnavailable`。每次执行前都会检查 `cRuntime`。

## C 回调、上下文和 RunLoop

以下片段声明 AXObserver 的回调，不注册监听。context 用于原生 API 原样传回的 void *，不可用于需要解引用指针的接口。createContext 保存 JS 值，回调最后一个参数收到原值。传入 null 时返回 null。释放上下文会丢弃携带该标识、尚未交付的事件。

```ts
import { callback, context, createContext, cfType, borrowed, defineFunction } from "FFI"

const axType = (name: string) => cfType(defineFunction(name, {
  framework: "ApplicationServices", returns: "size_t", parameters: []
})())
const observer = axType("AXObserverGetTypeID")
const element = axType("AXUIElementGetTypeID")
const info = createContext({ name: "windows" })
const onEvent = callback({
  returns: "void",
  parameters: [borrowed(observer), borrowed(element), borrowed("CFStringRef"), context]
}).bind((sender, target, notification, data) => {
  console.log(notification?.toJS(), data)
}, { delivery: "async" })
```

把 onEvent 传给 AXObserverCreate，把 info 传给 AXObserverAddNotification。用 addRunLoopSource(source) 把 AXObserverGetRunLoopSource 返回的受管引用加入主 RunLoop 默认模式。重复添加会报 invalidHandle。访问其他进程需要 macOS 辅助功能授权。

在主线程创建绑定和上下文。异步投递前会保留 borrowed(CF 类型) 实参，JS 收到的临时引用仅在回调内有效。如需留存，用 castCF 创建独立引用并负责释放。停止时先注销原生通知、对注册结果调用 dispose()，确认没有在途调用后释放观察者、onEvent 和 info。脚本退出会先移除通过 addRunLoopSource 注册的事件源，再回收上下文和回调。其他原生注册仍须由脚本注销。

## 常见错误

- `unsupportedSignature` 表示类型、参数顺序或已绑定的原型不匹配。`frameworkUnavailable` 和 `symbolNotFound` 表示当前系统缺少可用的框架或符号。
- `invalidArgument` 或 `outOfRange` 表示参数数量、值或缓冲区范围错误。`invalidHandle` 表示类型不匹配、已释放或已被消耗。`emptySlot` 表示输出槽尚未写入。
- 调用原生函数成功返回后，仍需按该函数的约定检查返回码和空值。

## 由脚本管理输出句柄

当函数返回 int32_t 状态码，成功时通过指针写入非零 uint32_t ID，可以使用下例声明输出参数。

```ts
import { defineHandle, handleOut } from "FFI"
const output = handleOut(defineHandle({
  type: "uint32_t", framework: "CoreAudio",
  release: "AudioHardwareDestroyProcessTap", releaseReturns: "int"
}))
const slot = output.allocate()
```

将 output 放入创建函数的 parameters，调用时传一次性 slot。状态为 0 且 ID 非零时，slot.value 是受管句柄，否则为 null。用 idValue 读取 ID，结束时调用 dispose()，不要再手动销毁同一 ID。脚本退出时会先停止通过 ObjC 启动的 AVAudioEngine，再按创建的逆序释放尚未释放的受管输出。普通指针读出的数字和外部 C 监听器仍需自行清理。

## 后台事件上限

每个绑定最多排队 256 个待交付事件。超限会停止该绑定并报告 `queueOverflow`。已投递但未执行的事件会在绑定释放或脚本退出时取消。此通道用于低频通知，不适用于实时音频。C 函数指针仍须先向事件源注销并等待在途调用结束。

## 异步对象 Block

```ts
const type = block({ returns: "void", parameters: [objc("NSData"), objc("NSError")] })
const handler = type.bind((data, error) => {
  console.log(data?.send("length"), error?.send("localizedDescription"))
}, { delivery: "async" })
```

异步交付要求 Block 或 C 回调返回 void，不支持 pointer(T) 内存视图。默认复制 NSData、NSString、NSError、NSNumber、NSDate 和 NSURL。仅当框架允许持有结果并稍后在主线程使用时才指定 `objects: "retain"`。原实例在绑定页面交付，可能为空，临时文件的访问期限不会延长。需要同步返回值时在主线程使用 `bind(fn)`。重复回调先注销再释放。页面关闭后不会再交付。实时回调仍需原生处理。

## 动态调用 Objective-C

用名称加载公开的系统框架。`methodSignature(name, selector, kind)` 查询运行时编码。依次用 `class`、`instance`、`protocol`、`classProtocol` 查询类方法、实例方法、协议实例方法、协议类方法，结果省略 self 和 _cmd。没有预置 Block 适配的 selector 可以传入已绑定的 Block。编码 `@?` 不包含 Block 签名，必须按 SDK 声明填写，ABI 错误可能导致宿主崩溃。

下面的示例在 macOS 14.4 及以上版本统计当前进程窗口数量。请保持脚本运行至回调完成，需同时授予两项运行时权限。枚举其他进程可能另需系统屏幕录制授权。

```ts
import { getClass } from "AppKit"
import { block, loadFramework, methodSignature, objc } from "FFI"

loadFramework("ScreenCaptureKit")
const owner = "SCShareableContent"
const selector = "getCurrentProcessShareableContentWithCompletionHandler:"
const signature = methodSignature(owner, selector, "class")
if (signature.returns !== "v" || signature.parameters.join() !== "@?")
  throw Error("Unexpected method signature")
const done = block({ returns: "void", parameters: [objc(owner), objc("NSError")] })
  .bind((content, error) => {
    try {
      if (error) console.error(error.send("code"))
      else console.log(content!.send("valueForKeyPath:", "windows.@count"))
    } finally { done.dispose() }
  }, { delivery: "async", objects: "retain" })
try { getClass(owner).send(selector, done) }
catch (error) { done.dispose(); throw error }
```

## CF 输出槽和有界数据输出

```ts
import { cfOut, owned, asObjC } from "FFI"

const errorType = cfOut(owned("CFErrorRef"))
const slot = errorType.allocate()
// 把 errorType 写入函数签名，并把 slot 作为实参传给函数。
function readError() {
  const ref = slot.value
  if (!ref) return null
  try { return asObjC(ref, "NSError") }
  finally { ref.dispose() }
}
```

每次调用分配一个槽。按原型选择 owned 接管一份引用，或 borrowed 自动保留借用值。主返回值为空时也可能有错误输出。CF 槽与 AppKit、UIKit 的错误槽不可混用。可变数组、数据、字典能以对应只读类型传入，反向转换会被拒绝。

对于 `int32_t (..., uint32_t *byteCount, void *data)`，签名最后两项可声明为 `pointer("uint32_t")` 和 `dataOut`。传入独立分配的字节数和类型化缓冲区，或在原生属性确实写出 CF 引用时传入对应的 cfOut 槽。例如 AudioObjectGetPropertyData 可以用同一签名读取设备格式结构体和 UID。先写入请求字节数，成功后再读取实际长度。请求必须非零、按元素对齐且不超容量。CF 引用必须恰好占一个指针。输出类型仍需按原生属性声明选择。

CMTime 使用 value、timescale、flags、epoch。CMTimeRange 使用 start 和 duration 两个 CMTime。二者在 Objective-C 和 FFI 之间可直接按值传递。整数须能用 JS 安全整数精确表达。

## 动态 CF 类型和带标签的指针

把框架公开的 GetTypeID 函数返回的数值交给 `cfType`。Create/Copy 返回值用 `owned`，借用的返回值用 `borrowed`。两者都会生成受管引用。不透明对象保留在原生侧。每个引用用完都要释放。

异构输出声明为 `cfOut(owned("CFTypeRef"))`，每次分配新槽，检查状态后再读值。可以比较 `ref.typeID`，或用 `castCF(ref, "CFArrayRef")` 检查并取得数组。用 `array.length` 获取长度。仅对元素均为 CF 对象的数组调用 `cfArrayElement(array, index, elementType)`。转换后的引用和取出的元素会单独持有原生对象，原引用释放后仍可使用。

字面字符串用 `cfString("AXWindows")`。系统导出的 CF 引用常量可用 `readCFConstant("CoreFoundation", "kCFBooleanTrue", "CFBooleanRef")`。请按 SDK 核对符号与指针类型。标量、函数和宏不适用。宿主能检查数据区，不能推断实际指针类型，错误声明可能导致崩溃。

如果 void 指针的布局由前一个 uint32_t 参数决定，可把数值标签映射到布局。输入和输出缓冲区需按对应类型分配。控制窗口需要 macOS 辅助功能权限。以下示例只封装和读取坐标。

```ts
import { cfType, defineFunction, owned, borrowed, pointer, taggedPointer } from "FFI"

const framework = "ApplicationServices"
const id = defineFunction("AXValueGetTypeID", {
  framework, returns: "size_t", parameters: []
})()
const value = cfType(id)
const data = taggedPointer({ 1: "CGPoint", 2: "CGSize", 3: "CGRect" })
const create = defineFunction("AXValueCreate", {
  framework, returns: owned(value), parameters: ["uint32_t", data]
})
const unpack = defineFunction("AXValueGetValue", {
  framework, returns: "uint8_t", parameters: [borrowed(value), "uint32_t", data]
})
const point = pointer("CGPoint").allocate()
try {
  point.write(0, { x: 80, y: 100 })
  const boxed = create(1, point)
  if (!boxed) throw Error("AXValueCreate failed")
  try {
    if (!unpack(boxed, 1, point)) throw Error("AXValueGetValue failed")
    console.log(point.read())
  } finally { boxed.dispose() }
} finally { point.dispose() }
```

## 接入新的系统 API

先查阅 SDK 声明和系统版本要求。调用 C 函数时，指定公开系统框架、返回值所有权和参数类型。同一脚本中的每个符号必须始终使用同一份签名。下面的示例只需要 C 运行时权限，运行时查询 CF 类型，最后分别释放复制的区域对象和为借用标识符创建的受管引用。

```ts
import { cfType, defineFunction, owned, borrowed } from "FFI"

const framework = "CoreFoundation"
const locale = cfType(defineFunction("CFLocaleGetTypeID", {
  framework, returns: "size_t", parameters: []
})())
const current = defineFunction("CFLocaleCopyCurrent", {
  framework, returns: owned(locale), parameters: []
})
const identifier = defineFunction("CFLocaleGetIdentifier", {
  framework, returns: borrowed("CFStringRef"), parameters: [borrowed(locale)]
})
const ref = current()
if (!ref) throw Error("CFLocaleCopyCurrent failed")
try {
  const name = identifier(ref)
  if (!name) throw Error("CFLocaleGetIdentifier failed")
  try { console.log(name.toJS()) } finally { name.dispose() }
} finally { ref.dispose() }
```

对新的 selector，结合 methodSignature 和 SDK 声明确认参数。Block 需要完整签名。使用 bindDelegate 绑定受支持的可写弱引用属性，也可用 UIKit.createProtocol 或 AppKit.createProtocol 创建独立的方法参数。同步 autoreleasing 对象输出可以使用 objectOut。尚不支持的指针布局和实时回调仍需单独适配。加载框架不会额外获得系统授权。

## 异步回调的临时代理

使用 bind(fn, { delivery: "async", scope: "callback" }) 时，每次交付都会建立独立的对象作用域。新代理在回调同步返回或抛错时失效。需要跨 await 使用时，先用 UIKit 或 AppKit 的 keepObject(proxy) 保留到绑定所在的上一级，并使用返回值。借用 CF 引用仍用 castCF 留存。

关闭绑定页面或调用 dispose() 会清空待投递事件。在途调用持有参数直到本次调用结束。注册到原生的 C 函数指针仍需先注销并排空。

## 队列和回调注销

createSerialQueue(label) 和 mainQueue() 返回受管队列。传给原生方法时直接使用队列，C 签名使用 dispatchQueue。addRunLoopSource(source, "common") 可加入主 RunLoop 的 common 模式，省略模式时使用 default。队列包装用完后 dispose()。

长期 C 注册可以交给 manageCallback(token, { context, source, queue, unregister })。source 是 addRunLoopSource 的返回值。unregister 为非空操作数组，每项为 { framework, name, args }。先用 defineFunction 声明对应函数，仅支持同步借用 CF 参数并返回 void 或 int32_t（0 成功）。注册对象保留注销所需的原生参数。

用 await registration.close() 停止交付、执行注销、移除事件源并排空指定串行队列。失败会抛出带 status 的 unregisterFailed，修复原因后可再次 close()。脚本退出共用该清理路径。只在注销后不会再产生新回调且在途调用能按声明排空时使用。若退出时注销仍失败，宿主会记录错误并保留已禁用的回调入口，直到进程结束。

## 只交付最新事件

异步 void Block 和 C 回调可使用 bind(fn, { delivery: "async", capacity: 1, overflow: "dropOldest" })。UIKit.createProtocol 和 AppKit.createProtocol 的每个 selector 也可设置这三个选项。最多一项正在执行和一项等待交付，更新时立即释放被替换项的引用。可与 scope: "callback" 合用。

适用于预览等允许丢失中间更新的场景。停止、错误或必须按顺序处理的事件应独立交付。省略容量和策略时保持原有 256 项上限，溢出停止投递并报错。该选项不提供实时音频调度。

### 带长度的间接输出

用 `pointerOut(pointer("uint8_t"), { owner: 0, length: 2 })` 声明借用的字节指针输出。下标从 0 开始，分别指定借用的 CF 所有者和独立分配的 `size_t *` 元素数输出。仅支持返回 `int32_t` 且 0 表示成功的函数。用描述符的 `allocate()` 创建槽，调用成功后通过 `slot.value` 读取只读视图。失败时值为 null。

调用 `CMBlockBufferGetDataPointer` 时用第 2 号参数提供的当前连续段长度，不能用第 3 号参数的总长度。视图只供读取，使用完调用 `dispose()`。所有者释放后不能再读。使底层地址失效的操作之前必须停止使用视图。
