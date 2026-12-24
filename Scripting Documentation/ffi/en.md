# Call C functions from TypeScript

Import from `FFI` in supported script contexts. Available frameworks and functions depend on the device, OS version and permissions. Bind C functions by name and prototype. For Objective-C classes and selectors, use `getClass` and `.send()` in `UIKit` or `AppKit`.

## Make your first call

Paste this example into a project's `index.tsx` or run it with the Agent's `scripting-ts eval`. Import `FFI` for the first time on the main thread. Widgets, chat file cards and plain code blocks do not load this module.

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

FFI calls run synchronously on the calling thread. For C functions that support background execution, group the work in one synchronous `Thread.runInBackground` closure and update the UI after it returns. Keep main-thread-only functions, callback binding and disposal, and calls that take callbacks or Blocks (including sort comparators) on the main thread.

You can also request `cRuntime` in the script manifest. Each script needs explicit approval. A grant for `objcRuntime` does not cover C functions. Revoking access causes even previously bound functions to throw `SCRIPT_API_ACCESS_DENIED`. Synchronous calls never prompt. A script launched with `Script.run()` uses its own permissions.

## Map C prototypes to TypeScript

The editor offers completions and signature checks for built-in prototypes. You can also declare other exported functions. List parameters in C order and use `parameters: []` for zero arguments. Signature strings, numeric addresses and variadic calls are unsupported.

## Declare a function by name

After obtaining access in the first example, bind other functions directly. Omit `framework` to search symbols visible in the current process, or pass a system framework name or `"System"`. File paths are not accepted.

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

TypeScript infers the call from your declaration. Verify it against the native header, especially integer widths, floating-point types and pointers. A mismatch such as `int` in place of `double` can crash the app even though both map to JS `number`. Use up to eight arguments. Each framework and symbol pair must keep one signature during a run.

The table includes conversions specific to built-in prototypes. Custom functions accept `out("int")`, `out("double")` and `out("CGRect")`. The IOKit dictionary output slot and sort comparators belong to their built-in functions. For other functions, follow the pointer, reference and callback examples below.

| C type or convention | Declaration and value |
| --- | --- |
| `double`, `CGFloat`, `int`, `size_t` | Use the exact type name and pass a number. Integers must fit both the native type and the JS safe integer range |
| `const char *` | Use `"cstring"` and pass a string without NUL. `strlen` counts UTF-8 bytes |
| Output `double *`, `int *`, `CGRect *`, `CFMutableDictionaryRef *` | Declare with `out(type)`. Pass a fresh slot for each call and read `.value` after a successful write |
| `CGRect`, `CGPoint`, `NSRange`, `CGAffineTransform` | Use the same object shapes as UIKit and AppKit. A rectangle has `{ x, y, width, height }` |
| `NSString`, `CFStringRef` | Pass JS strings for NSString. CF strings are owned references. Use the default allocator `null` and UTF-8 encoding `0x08000100` |
| Handles and CF references | A missing reference returns `null`. Call `dispose()` in `finally` on owned resources. A consumed reference cannot be reused |

Run the following snippets after approval inside the first example. Add any extra imports at the top of the file.

```ts
const inset = defineFunction("CGRectInset", {
  returns: "CGRect",
  parameters: ["CGRect", "CGFloat", "CGFloat"]
})
console.log(inset({ x: 1, y: 2, width: 10, height: 14 }, 2, 3))
// { x: 3, y: 5, width: 6, height: 8 }
```

## Buffers and synchronous callbacks

Also import `buffer` from `FFI`. Allocate 1 to 1048576 bytes and use zero-based offsets. Use `"Comparator"` with `qsort` and `"ComparatorBlock"` with `qsort_b`. Both work on single-byte elements. The comparator receives two byte values and returns a negative integer, zero or a positive integer. It runs synchronously within this call.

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

## Read available hardware properties

Also import `kIOMainPortDefault`. Run the example after approval. The service lookup consumes the matching dictionary even if no service matches. The property dictionary supports numeric and boolean values. Missing keys return `undefined`. Keep missing values distinct from zero and check units before displaying measurements. A physical device may omit fields or services. Simulator readings may come from the host Mac.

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

## Custom structures and pointers

Run these examples after approval. Add `defineStruct`, `pointer`, `borrowed`, `owned`, `defineHandle` and `consumed` to the imports from `FFI`.

`defineStruct` computes native layout in field order. Nested structures are supported. Match field order and widths to the header and use nonnumeric field names. Bit fields, unions and packed layouts are unsupported. Inspect `size` and `alignment` in bytes.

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

`pointer(T).allocate(count)` allocates zeroed elements, one by default, up to 1 MiB per allocation. Indexes are zero based. `read(index)`, `write(index, value)` and `copyFrom(source, count)` use elements. Check whether a native length argument counts elements or bytes. The host cannot check how a C function accesses its pointer arguments.

- `borrowed(pointerType, { count, owner: 0 })` borrows memory from the first argument. Disposing of the owner invalidates this view. Omit owner only for stable static storage.
- `owned(pointerType, { count, release: "free" })` takes ownership of returned memory. Choose the release function matching the native allocator. Null pointers return `null`.
- Set the returned element count according to the native contract. Numeric addresses are not accepted.

## Core Foundation and resource ownership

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

`owned("CFStringRef")` takes a reference transferred by the native function. For a `borrowed("CFStringRef")` result, the host retains a reference. Call `dispose()` when done in both cases. Use `toJS()` only for property-list values. Passing a borrowed argument preserves the owner. A parameter declared with `consumed(T)` transfers ownership on entry into the native function. Never reuse a transferred resource.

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

`defineHandle` supports pointers and uint32_t handles whose invalid value is null or zero. Supply a single-argument release function, optionally with a `framework`. Set `releaseReturns` to `"void"` (default) or `"int"` (zero for success). Usually `handle.dispose()` suffices. This example explicitly transfers the handle to the release function. Script exit cleans up resources still owned by the script.

## Use Objective-C objects in C functions

Before binding a function that uses objects, import the platform module (`AppKit` on Mac or `UIKit` on iPhone and iPad) and obtain both `objcRuntime` and `cRuntime`. Bind and call these functions on the main thread, outside `Thread.runInBackground`. This Mac example passes a button to an AppKit C function. When the function returns the same instance, you can check proxy identity with `===`.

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

| Native signature | FFI declaration and use |
| --- | --- |
| Instance argument | `objc("ClassName")` borrows a non-null instance for the call. Subclasses are accepted. Pass a proxy from the current run. Use page-scoped proxies only while that page is active and in scope |
| Object passed by address | `objcIn("CATapDescription")` passes the address of a temporary slot containing one non-null object pointer. Use only as the final argument of `int32_t (..., uint32_t byteCount, const void *)`. Supply one pointer’s size (8 on 64-bit systems). The callee may only read the slot synchronously and must not store its address |
| Audio unit metering | `audioUnit` borrows the underlying unit from an `AUAudioUnitV2Bridge` proxy in the current run. Use it only for the two AudioToolbox calls below. The unit stays owned by the bridge |
| Object result | Follow the native ownership contract. Use `borrowed(objc("NSURL"))` for +0 (the host retains it) or `owned(objc("NSURL"))` for +1 (the host takes ownership). The result is a proxy or `null`. The page or script manages its lifetime |
| Object output such as `NSError **` | Import `objectOut` from `FFI`. Declare `const errorOut = objectOut(borrowed(objc("NSError")))` and include `errorOut` in `parameters`. Pass a fresh slot from `errorOut.allocate()` on each call, then read its `.value`. Use `owned` if the function transfers ownership |
| `Class` and `SEL` | Import `objcClass` and `selector` from `FFI` as signature types. For the former, pass the class proxy from `getClass(...)`. For the latter, pass the full method name, such as `"setObject:forKey:"`. A missing result maps to `null` |
| `NSString *` value | Custom functions can use `"NSString"` to accept a JS string and return a JS string or `null`. Use an object signature to preserve native identity |

For example, `AudioHardwareCreateProcessTap` on Mac takes a `CATapDescription *` and an `AudioObjectID *`. Declare `parameters: [objc("CATapDescription"), pointer("uint32_t")]` and `returns: "int32_t"`. Passing the description to `borrowed("CFTypeRef")` causes `invalidHandle` before the system function runs. Destroy a successfully created tap with `AudioHardwareDestroyProcessTap`. Disposing of the output slot only releases the slot.

### Read a mixer input level on Mac

For example, to update a tap you own with `AudioObjectSetPropertyData`, declare the last two parameters as `"uint32_t", objcIn("CATapDescription")` and pass `8, description`. Tap creation still takes `objc("CATapDescription")`.

Pass a running `AVAudioMixerNode` proxy to this function. The supported calls are `AudioUnitSetProperty` for metering mode (3007) and `AudioUnitGetParameter` for Float32 parameter reads. Allow audio to render after enabling metering, then poll the pre-gain level on input bus 0 from a script timer. Parameters 1000 and 1001 refer to the left and right channels. Silence alone cannot prove that recording access was denied.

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

### Share an instance with Core Foundation

`asCF` and `asObjC` share the native instance. This example adds an entry through Objective-C and clears the dictionary through Core Foundation. Put the imports at the top of the file and run the remaining code after the two permission checks above.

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

Use the class matching the declared reference type in the following table. Read-only references cannot be upgraded to mutable references. Generic `CFTypeRef` casts are unsupported. Dispose of the reference returned by `asCF` when finished. The original proxy remains valid in its own scope. Use `ref.toJS()` if you only need a JS property-list value.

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

## C function pointers and Objective-C Blocks

Import `callback`, `block`, `pointer`, `borrowed` and `defineFunction` from `FFI`. Both functions below search a sorted C array for 7. The comparator for `bsearch` is a C function pointer. The comparator for `bsearch_b` is a Block with a different calling convention. Each `int` occupies four bytes. Both comparator pointers refer to valid elements.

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

- Declare up to eight parameters using scalars, by-value structs, `objc("ClassName")` or `pointer(T)`. Each pointer is either `null` or a single-element view valid only during that callback. Call `read()` inside the callback to keep the value. Return `void`, a scalar or a by-value struct. Return any required value synchronously.
- **Synchronous use** allows a plain JS function. It expires when the native call returns. Exceptions thrown by the callback propagate to the caller after the native function returns.
- **Callbacks with object arguments** receive an object proxy or `null`. They require both permissions. Object callbacks are synchronous on the main thread unless explicitly bound for async delivery. See the UIKit and AppKit guide for an array enumeration example.
- **Deferred use with value arguments or repeated synchronous use** requires a binding created with `bind(fn)`. Keep the script running. Unregister with the native API and wait for pending calls to finish before calling `dispose()` and exiting. C function pointers have no universal unregister operation. Calling one after release can crash the app. A Block copied by native code stops invoking JS after disposal.
- JavaScript callbacks from native code run on the main thread. Without explicit async delivery, native worker threads can only notify bound callbacks that return `void` and take only scalar or by-value struct arguments. Their arguments are copied and queued on the main thread. Other worker callbacks report `wrongThread`. The runtime reports `callbackUnavailable` if it cannot create the callback. It checks `cRuntime` before each invocation.

## C callbacks, context and RunLoop

This fragment declares an AXObserver callback without registering it. Use context for a void * that native code passes back unchanged. The API must never dereference it. createContext holds a JS value and the callback receives the original value. Passing null delivers null. Disposing the context drops pending events carrying its token.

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

Pass onEvent to AXObserverCreate and info to AXObserverAddNotification. Call addRunLoopSource(source) with the managed reference from AXObserverGetRunLoopSource to attach it to the main RunLoop in default mode. Duplicate registration raises invalidHandle. Accessing other processes requires macOS Accessibility permission.

Create bindings and contexts on the main thread. Async delivery retains borrowed CF arguments before queuing. The temporary references expire when the callback returns. Use castCF to retain an independent reference and dispose it when done. Remove native notifications and dispose the registration first. Wait for in-flight calls to finish before disposing the observer, onEvent and info. Script exit detaches sources registered through addRunLoopSource before releasing contexts and callbacks. The script must unregister other native sources itself.

## Troubleshooting

- Check type names, parameter order and earlier bindings for `unsupportedSignature`. A missing framework or export results in `frameworkUnavailable` or `symbolNotFound`.
- Check argument counts, values and buffer bounds for `invalidArgument` or `outOfRange`. An `invalidHandle` has the wrong type or was disposed of or consumed. An `emptySlot` has no output yet.
- Always check the native function's status and any nullable results.

## Manage output handles

Use an output handle when a function returns an int32_t status and writes a nonzero uint32_t ID on success.

```ts
import { defineHandle, handleOut } from "FFI"
const output = handleOut(defineHandle({
  type: "uint32_t", framework: "CoreAudio",
  release: "AudioHardwareDestroyProcessTap", releaseReturns: "int"
}))
const slot = output.allocate()
```

Declare output in parameters and pass a fresh slot to the creation function. A zero status and nonzero ID produce a managed slot.value. Otherwise the value is null. Read idValue and call dispose() when done. Never destroy the same ID manually. Script teardown stops AVAudioEngine instances started through ObjC before releasing outstanding managed outputs in reverse creation order. Numbers read from ordinary pointers and external C registrations still require manual cleanup.

## Background event limit

Each binding can queue up to 256 pending events. Above this limit delivery stops with `queueOverflow`. Disposal or script exit cancels pending delivery. Use this channel for low-frequency notifications and keep real-time audio off it. Unregister C function pointers at their source and wait for calls in flight before disposal.

## Asynchronous object Blocks

```ts
const type = block({ returns: "void", parameters: [objc("NSData"), objc("NSError")] })
const handler = type.bind((data, error) => {
  console.log(data?.send("length"), error?.send("localizedDescription"))
}, { delivery: "async" })
```

Async delivery requires a void Block or C callback and excludes pointer(T) memory views. By default objects are copied (NSData, NSString, NSError, NSNumber, NSDate and NSURL). Use `objects: "retain"` only when the framework permits retaining its result and using it later on the main thread. The same instance is delivered to the binding page. It can be null. This does not extend temporary file access. For synchronous results use `bind(fn)` on the main thread. Unregister repeated callbacks before disposal. Page closure suppresses late delivery. Keep real-time callbacks in native code.

## Dynamic Objective-C calls

Load a public system framework by name. Query the encodings of a class or instance method, or a protocol requirement, using `methodSignature(name, selector, kind)`. Kinds are `class`, `instance`, `protocol` and `classProtocol`. Results exclude self and _cmd. When a selector has no built-in Block adapter, supply a bound Block matching the SDK declaration. The encoding `@?` alone does not identify the Block signature. A wrong ABI can crash the host.

On macOS 14.4 or later this example counts windows of the current process. Keep the script alive until delivery. Both runtime permissions are required. Other processes may require screen recording permission.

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

## CF slots and bounded data outputs

```ts
import { cfOut, owned, asObjC } from "FFI"

const errorType = cfOut(owned("CFErrorRef"))
const slot = errorType.allocate()
// Declare errorType in the signature and pass slot to the native function.
function readError() {
  const ref = slot.value
  if (!ref) return null
  try { return asObjC(ref, "NSError") }
  finally { ref.dispose() }
}
```

Allocate a fresh slot per call. Choose owned to adopt a reference or borrowed to retain a borrowed value according to the prototype. An error may be present even when the primary result is null. CF slots are separate from AppKit and UIKit error slots. Mutable arrays, data and dictionaries can pass as their read-only counterparts. The reverse conversion is rejected.

For `int32_t (..., uint32_t *byteCount, void *data)`, declare the last two arguments as `pointer("uint32_t")` and `dataOut`. Pass a separately allocated byte count and typed buffer. Use a matching cfOut slot only for properties that write a CF reference. For example, AudioObjectGetPropertyData can read the device format and UID with one signature. Write the requested byte count first and read the actual length on success. The request must be nonzero, element-aligned and within capacity. A CF reference takes exactly one pointer. Match the output type to the native property.

CMTime contains value, timescale, flags and epoch. CMTimeRange contains two CMTime values named start and duration. Both can pass by value between Objective-C and FFI. Integers must fit the JS safe range.

## Dynamic CF types and tagged pointers

Call the framework’s public GetTypeID function and pass its numeric result to `cfType`. Use the descriptor with `owned` for Create/Copy, or `borrowed` for an unowned result. Both produce managed references. Keep opaque objects in native code. Dispose each wrapper after use.

For heterogeneous outputs, declare `cfOut(owned("CFTypeRef"))`, allocate a fresh slot and check the status before reading its value. Compare `ref.typeID` or use `castCF(ref, "CFArrayRef")` for a checked view. Read `array.length` and use `cfArrayElement(array, index, elementType)` only for arrays of CF objects. Each view or element owns a separate retain and survives disposal of its source.

Use `cfString("AXWindows")` for string literals. For an exported CF reference constant use `readCFConstant("CoreFoundation", "kCFBooleanTrue", "CFBooleanRef")`. Verify the exact symbol and pointer type against the SDK. Scalar globals, functions and macros are incompatible. The host checks the data section but cannot infer the pointee type. A false declaration can crash the host.

For a void pointer whose layout depends on the preceding uint32_t, map each numeric tag to a layout. The input or output buffer must be allocated with the corresponding type. Window control requires macOS Accessibility permission. This example only boxes a point.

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

## Using a new system API

Check the SDK declaration and OS availability first. For a C function, specify the public system framework, return ownership and argument types. Bind each symbol with one consistent signature per script. This example uses a CF type discovered at runtime. It needs the C runtime grant. It releases both the copied locale and the retained wrapper for the borrowed identifier.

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

For a new selector, check methodSignature and the SDK declaration together. A Block needs a complete signature. Use bindDelegate for a supported writable weak property or createProtocol in UIKit or AppKit for a separate method argument. Use objectOut for synchronous autoreleasing object outputs. Unsupported pointer layouts and real-time callbacks still require separate support. Framework loading grants no additional system permissions.

## Temporary proxies in asynchronous callbacks

Using bind(fn, { delivery: "async", scope: "callback" }) creates an object scope for each delivery. New proxies expire on synchronous return or throw. Before an await, use keepObject(proxy) from UIKit or AppKit and use the returned proxy in the binding’s parent scope. For borrowed CF references, use castCF.

Closing the binding page or calling dispose() clears pending events. A running callback keeps its arguments until it returns. Unregister and drain native C callback sources before disposing their bindings.

## Queues and callback removal

createSerialQueue(label) and mainQueue() return managed queues. Pass the queue directly to native methods and use dispatchQueue in C signatures. addRunLoopSource(source, "common") attaches to the main RunLoop in common modes. The default mode is used when omitted. Dispose queue wrappers after use.

For a long-lived C binding use manageCallback(token, { context, source, queue, unregister }). Pass the registration from addRunLoopSource as source. Supply a nonempty array of { framework, name, args } operations for unregister. Declare each function with defineFunction first. Removal accepts synchronous borrowed CF arguments and a void or int32_t result (zero for success). The registration holds native removal arguments.

Use await registration.close() to stop delivery, unregister, detach the source and drain the specified serial queue. On unregisterFailed, inspect status, resolve the cause and call close() again. Script exit uses the same cleanup. Use only when successful removal prevents new callbacks and outstanding calls can be drained as declared. If removal still fails at exit, the host logs the failure and preserves a disabled callback entry until process termination.

## Deliver only the latest event

Use bind(fn, { delivery: "async", capacity: 1, overflow: "dropOldest" }) for asynchronous void Blocks and C callbacks. The same options apply per selector in UIKit.createProtocol and AppKit.createProtocol. At most one item waits while another executes. Replacement releases the old pending references immediately. This works with scope: "callback".

Use this for previews or other updates that can skip intermediate states. Keep stop events, errors and ordered messages separate. Omitting both options preserves the existing limit of 256 pending events with delivery stopped on overflow. This does not provide real-time audio scheduling.

### Indirect outputs with a length

Declare borrowed byte storage with `pointerOut(pointer("uint8_t"), { owner: 0, length: 2 })`. The zero-based indices select a borrowed CF owner and a separate allocated `size_t *` element count. This requires an `int32_t` status with zero indicating success. Create a slot with the descriptor’s `allocate()`. Read the resulting view via `slot.value`, which is null on failure.

For `CMBlockBufferGetDataPointer`, use the contiguous length at argument 2. The total at argument 3 can span multiple segments. The view is read-only. Call `dispose()` when finished. Disposing the owner invalidates reads. Stop using the view before operations that invalidate the underlying address.
