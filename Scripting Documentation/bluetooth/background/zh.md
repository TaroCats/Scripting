在 iPhone 和 iPad 上，`BluetoothBackground` 通过已安装脚本注册的 `bluetooth.tsx` 处理 BLE 中心设备事件。符合条件的事件可以唤醒 Scripting，也可以在系统回收 App 进程后重新启动它。

macOS 上，`getCapabilities()` 返回 `supported: false` 和 `restoration: "unsupported"`。`list()` 返回空数组，`get()` 返回 `null`。注册、变更及后台事件处理会报错。前台脚本仍可使用 `BluetoothCentralManager` 和 `BluetoothPeripheralManager`。

## 注册

在编辑器菜单中选择 Add Bluetooth Background Script 创建 `bluetooth.tsx`。在 `index.tsx` 中显式注册：

```tsx
await BluetoothBackground.register({
  id: "sensor",
  target: {serviceUUIDs: ["180F"], localName: "My Sensor"},
  subscriptions: [{serviceUUID: "180F", characteristicUUID: "2A19"}],
})
```

注册需要前台主 App、蓝牙授权及该任务的后台执行授权。入口固定为 `bluetooth.tsx`，不接受 entry 参数。仅创建文件不会启用后台任务。注册完成只代表保存成功，不代表连接或设备认证成功。

代码与精确 npm 依赖需预先准备在本机。源文件或依赖变化后需要前台重新注册；后台不编译或安装依赖。

## 后台入口

```tsx
BluetoothBackground.handleEvents(async (event, context) => {
  if (event.type === "gap" || event.type === "disconnected") return
  if (event.type !== "ready") return
  const state = await context.session.getState()
  console.log(state.peripheralId)
})
```

模块加载时同步注册一个 handler。connected 只表示链路连接，ready 还表示声明的通知订阅已就绪。事件提供 id、taskId、revision、generation、sessionEpoch、sequence、timestamp（Unix 毫秒）、peripheralId；通知包含 characteristic 和 Data 类型的 value；错误包含 code 与 message。

session 提供 `getState()`、`readRSSI(options?)`、`readValue()`、`writeValue()`、`maxWriteValueLength()` 和 `receiveValue()`。特征定位必须同时包含 `serviceUUID` 与 `characteristicUUID`。写入类型为 `withResponse` 或 `withoutResponse`。`timeoutMs` 为 1–4000，并受本次事件剩余执行预算限制。已订阅特征不能同时调用 `readValue()`，避免通知与读取响应混淆。

请求响应协议应先取得 getState().lastSequence，写入后调用 receiveValue({characteristic, afterSequence, timeoutMs})；写入完成前收到的通知也会缓存。后续使用返回事件的 sequence 更新游标。游标只属于当前 sessionEpoch；同一特征最多一个待完成接收。已交给接收者的通知不再另派发一次事件。

context.checkpoint.read()/write(value) 可保存最多 64 KiB JSON；私密数据使用 Keychain。设备可能已经执行命令而脚本尚未保存结果，因此不要把旧命令当作可自动重放的 checkpoint。

## 锁屏记录 RSSI

外设已连接时，`readRSSI()` 可以读取一次信号强度，单位为 dBm。可以在服务发现完成前的 `connected` 中调用，也可以在订阅就绪后的 `ready` 中调用。默认超时时间为 2 秒。每条连接同时只能有一个未完成的 RSSI 请求。读取超时后，连接会继续保持。在原回调到达或链路结束前，下一次读取可能返回 `OPERATION_PENDING`。信号强度变化本身不会触发脚本事件。

外设未连接时，Promise 会以 `SESSION_NOT_READY` 拒绝。读取期间断连返回 `DISCONNECTED`，超时返回 `TIMEOUT`，Core Bluetooth 读取失败返回 `READ_FAILED`。

测试时，将下面的代码用作 `bluetooth.tsx` 中唯一的事件处理函数。它记录事件，并在每次 `ready` 时读取一次 RSSI，不写入外设。

```tsx
const key = "background-ble-rssi-test"

BluetoothBackground.handleEvents(async (event, context) => {
  const handledAt = Date.now()
  let rssi: number | undefined
  let sampleAt: number | undefined
  let error = event.error?.code
  if (event.type === "ready") {
    try {
      rssi = await context.session.readRSSI({ timeoutMs: 1000 })
      sampleAt = Date.now()
    } catch (cause) {
      error = (cause as { code?: string } | null)?.code ?? String(cause)
    }
  }
  const previous = Keychain.get(key)
  const entries = previous ? JSON.parse(previous) : []
  const entry = {
    taskId: event.taskId, type: event.type, eventAt: event.timestamp,
    handledAt, sessionEpoch: event.sessionEpoch, rssi, sampleAt, error,
  }
  const log = JSON.stringify([...entries, entry].slice(-50))
  if (!Keychain.set(key, log, { accessibility: "first_unlock_this_device" })) {
    throw new Error("无法保存蓝牙事件日志")
  }
})
```

在同一项目的 `index.tsx` 中加上 `console.log(Keychain.get("background-ble-rssi-test"))` 查看日志。保存后在前台重新注册。测试首次连接时，先在外设不在范围内时注册，锁屏后再让外设进入范围。测试重连时，保持锁屏，离开蓝牙范围后再返回。将 `handledAt`、`sampleAt` 与重新打开 App 的时间比较，用 `sessionEpoch` 区分两次连接的读数。手动划掉 App 的场景单独做一次对照。

App 被挂起时，符合条件的连接、断开和特征通知可以唤醒它。App 被系统回收后，若有待处理的蓝牙请求且对应事件发生，系统可以重新启动 App 并触发 `restored`。从 App 切换器划掉 Scripting 后，需要手动打开 App 恢复后台蓝牙。仅凭锁屏后的等待时间无法确认进程已被挂起。手机重启后先解锁一次，再开始测试。[Apple 蓝牙状态恢复规则](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules)

## 管理和限制

getCapabilities 获取能力与限制；list/get(id) 查询本脚本任务；setEnabled(id, false) 停用；unregister(id) 解除注册。重新启用需要前台和有效执行包。更多 → 自动化中的 Background Bluetooth 页面可查看和管理任务。

退出 index.tsx 不停用显式注册的后台任务；改名、删除或替换脚本会使本机注册失效。导入脚本不会继承任务授权。

系统按蓝牙事件调度执行；State Restoration 恢复原生请求，bluetooth.tsx 重建脚本状态，不恢复旧 JS 堆。不要依赖全局变量和定时器长期存在。保持 handler 简短；协作式预算不能强制中断同步 JS 死循环。

后台上下文不展示界面、不申请新权限、不申请音频保活、不创建旧蓝牙 manager。同设备已被现有脚本使用时，后台任务主动让出。系统策略、无线状态及用户操作影响重新拉起；请查看 `(await BluetoothBackground.getCapabilities()).limitations`，不能把恢复机制视为始终运行或保证唤醒。

纯 JavaScript 依赖可以使用本地模块图及 `buffer`、`util`、`stream` 等兼容模块；安全随机数通过 `crypto.getRandomValues` 提供。后台入口不提供文件、网络及 VM 模块（`fs`、`http`、`net`、`tls`、`vm`），蓝牙操作和状态保存应使用 session 与 checkpoint。定时器仅属于当前短事件执行，不能用于长期保活。
