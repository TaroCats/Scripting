本节说明 `Script` 模块中与脚本最小化及恢复相关的 API，用于在 iPhone 和 Mac 上支持“UI 可收起但脚本实例不终止”的运行模式，以及在脚本实例存活期间对恢复与再次触发行为进行监听。

这些能力适用于：

* 带有 UI 的长生命周期脚本，需要在用户收起界面后保持状态
* 不提供 UI 但希望常驻运行的脚本，例如仅发送通知或等待外部触发

### Mac 独立脚本窗口

在 Mac 主 App 中，点击黄色按钮、按 ⌘M 或调用 `Script.minimize()` 都会最小化独立脚本窗口并触发一次 `onMinimize`。点击运行中图标或从程序坞恢复时，原页面及其状态会保留，`onResume` 收到的 `resumeFromMinimized` 为 `true`。点击已显示窗口的运行中图标只会将窗口置前。

再次点击脚本卡片或通过运行链接启动时，App 会优先复用可恢复的脚本实例。如果实例已注册 `onResume` 且当前没有窗口，点击运行中图标会传入 `resumeFromMinimized: false`，脚本可以再次调用 `Navigation.present()`。

最小化仅适用于独立根窗口。附加到其他窗口的表单、浮动面板、菜单栏弹窗和扩展不支持此操作。

---

## 运行机制概述

### 脚本实例生命周期

* 调用 `Script.minimize()` 不会终止脚本实例
* 只有调用 `Script.exit()` 才会真正结束脚本实例并释放资源
* `Script.onResume()` 仅在脚本实例仍然存活时触发
* 若脚本实例已调用 `Script.exit()`，后续触发将创建新的脚本实例并重新执行入口文件

`Script.run()` 每次启动独立实例，不会恢复已最小化的实例。

### 与 URL Scheme 的关系

* 使用 `scripting://run/...` 触发同一脚本时：

  * 若已有实例存活，则触发 `Script.onResume()`
  * 不会重新执行入口文件
* 使用 `scripting://run_single/...` 触发时：

  * 会关闭之前的所有脚本实例
  * 不会触发既有实例的 `onResume`
  * 会创建新实例并重新运行入口文件

---

## API 说明

### `Script.supportsMinimization(): boolean`

判断当前运行环境是否支持脚本最小化能力。

并非所有运行环境都支持最小化，例如特定扩展环境可能不允许。

```ts
if (Script.supportsMinimization()) {
  // 可以启用最小化逻辑
}
```

---

### `Script.isMinimized(): boolean`

判断当前脚本是否处于最小化状态。

```ts
if (Script.isMinimized()) {
  console.log("当前处于最小化状态")
}
```

---

### `Script.minimize(): Promise<boolean>`

将当前脚本最小化。最小化后：

* UI 会被收起
* 脚本实例继续存活
* 不会触发 `Script.exit()`

行为规则：

* 若脚本已处于最小化状态，不会重复执行
* 在 iOS 上启用多窗口模式后，该方法会被忽略
* 返回值：

  * `true` 表示最小化成功
  * `false` 表示未执行最小化（例如环境不支持或被忽略）

```ts
async function handleMinimize() {
  if (!Script.supportsMinimization()) return

  const success = await Script.minimize()
  if (!success) {
    console.log("最小化未执行")
  }
}
```

---

### `Script.enableMinimize(enabled?: boolean): void`

在 Mac 上调用 `Script.enableMinimize()` 后，点击独立根窗口的红色关闭按钮或按 ⌘W 也会最小化窗口。默认保留正常关闭行为。传入 `false` 可恢复正常关闭，黄色按钮仍能最小化。

在 iOS 上，为脚本的**根界面**（用 `Navigation.present` 展示的第一个页面，无论是 sheet 还是全屏页面）开启“下拉关闭即最小化”。

开启后，当用户通过**手势下拉关闭根页面**时，脚本会被最小化而不是结束：界面隐藏、脚本实例继续运行、触发 `Script.onMinimize`，并可从运行中脚本列表恢复——效果等同于调用了 `Script.minimize()`。

行为规则：

* 仅影响根页面的交互式关闭。通过 `Navigation.useDismiss()(result)` 进行的程序化关闭仍会正常关闭页面，并以 `result` 兑现 `present` 的 promise。
* `Script.exit()` 仍会完全终止脚本。
* 在 iOS 多窗口模式下不生效。
* 默认不开启。调用时省略参数等同于传入 `true`，传入 `false` 可关闭该行为。
* 脚本处于最小化状态时，原 `Navigation.present` 的 promise 会保持 pending（与 `Script.minimize()` 一致）。请用 `Script.onResume()` 在脚本恢复时进行处理。

```ts
// 用户下拉收起 sheet 时让脚本继续存活。
Script.enableMinimize()

await Navigation.present({
  element: <MyView />,
  modalPresentationStyle: "pageSheet",
})
```

---

### `Script.onMinimize(callback: () => void): () => void`

监听脚本进入最小化状态。

触发时机：

* 成功调用 `Script.minimize()` 后
* 脚本由前台进入最小化状态时

返回值为一个函数，用于移除该监听。

```ts
const remove = Script.onMinimize(() => {
  console.log("脚本已最小化")
})

// 取消监听
remove()
```

---

### `Script.onResume(callback: (eventDetails: ResumeEventDetails) => void): () => void`

监听脚本恢复或再次被触发事件。

恢复事件的前提是：

* 脚本实例仍然存活
* 未调用 `Script.exit()`

返回值为一个函数，用于移除监听。

```ts
const remove = Script.onResume(details => {
  console.log("恢复事件:", details)
})
```

---

## ResumeEventDetails 结构说明

```ts
type ResumeEventDetails = {
  resumeFromMinimized: boolean
  widgetParameter: string | null
  controlWidgetParameter: string | null
  queryParameters: Record<string, any> | null
  notificationInfo: NotificationInfo | null
}
```

字段说明：

### `resumeFromMinimized: boolean`

* `true`：脚本是从最小化状态恢复
* `false`：并非从最小化恢复，可能是其他触发方式

---

### `widgetParameter: string | null`

通过点击桌面小组件触发脚本恢复时传入的参数。

---

### `controlWidgetParameter: string | null`

通过点击控制中心小组件触发脚本恢复时传入的参数。

---

### `queryParameters: Record<string, any> | null`

恢复时传入的参数。以 JSON 对象方式恢复时保留 JSON 值的类型；通过 `scripting://run/...` URL Scheme 恢复时所有值都是字符串。

---

### `notificationInfo: NotificationInfo | null`

通过点击通知触发恢复时传入的通知信息。

---

## 场景说明

### 带 UI 的脚本

#### 最小化流程

* 脚本在前台运行
* 调用 `Script.minimize()`
* 成功后：

  * 触发 `Script.onMinimize`
  * UI 被收起
  * 脚本实例继续存活

#### 从最小化恢复

* 用户在 App 内点击运行中的脚本入口
* 触发 `Script.onResume`
* `eventDetails.resumeFromMinimized === true`

---

### 脚本处于前台时的外部触发

当脚本仍在前台且实例存活：

* 点击通知
* 通过 widget 触发 run URL Scheme

以上情况都会触发 `Script.onResume`，并携带对应的参数字段。

---

### 不提供 UI 的脚本（后台常驻）

若脚本未调用 `Script.exit()`：

* 即使未呈现 UI
* 通过点击通知或其他方式再次触发脚本
* 将触发已注册的 `Script.onResume`

若脚本调用了 `Script.exit()`：

* 点击通知或再次触发
* 会创建新的脚本实例
* 重新执行入口文件
* 不会触发旧实例的 `onResume`

---

## 使用建议

* 使用 `Script.supportsMinimization()` 判断环境后再提供最小化能力
* 需要维持脚本状态时不要调用 `Script.exit()`
* 使用 `Script.onResume()` 统一处理恢复、自 widget、通知或 URL 触发的逻辑
* 若希望避免并发实例，应使用 `run_single` 或 `singleMode: true`

以上机制可用于构建具备长生命周期、可收起 UI、支持多种触发来源的脚本运行模型。


## 相机控制恢复

已有相机脚本收到后续原生拍摄批次时，通过 `event.cameraControlParameter` 获取；无拍摄资源的恢复事件为 null。尽早注册监听，同时处理首次启动的 `Script.cameraControlParameter` 和恢复事件字段，首次属性仍保持初始值。完整示例见[相机控制](../../camera_control/)。

`onResume` 只交付事件，不会重启采集。返回系统拍摄体验时，脚本需自行恢复相机和交互。参数为 null 不能识别启动来源，仅处理文件本身不需要相机。依赖最小化相机脚本恢复前，请阅读[系统拍摄入口要求](../../camera_control/)。


## 全屏手势最小化

对于 fullScreen / overFullScreen 页面，可配置 `Navigation.present({ element, modalPresentationStyle: "fullScreen", swipeBackBehavior: "minimize" })`。这与控制系统 sheet 下拉行为的 `Script.enableMinimize()` 独立，仅适用于支持最小化环境中的第一个呈现页面。嵌套页面或不支持的环境会禁用手势，不会改成关闭。最小化完成后触发一次 `onMinimize`，present 的 Promise 继续等待；取消手势不改变状态。完整规则和示例见[展示一个简单视图](../../views/present_views/present_a_simple_view/)。


## 恢复来源

`event.invocation` 是本次恢复的冻结来源快照，`Script.invocation` 保留首次启动历史。多个调用者分别对应独立事件，请将事件来源与同一事件的参数一起使用。服务 `call` 不触发 `onResume`，请改用服务回调的第二参数。
