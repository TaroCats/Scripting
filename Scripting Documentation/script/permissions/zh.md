Scripting 默认开启**按脚本申请权限**。在设置中关闭后，尚未设置权限的 API 可以直接调用。已保存的允许和拒绝决定仍然生效。

`Script.requestAccess` 可在首次调用 API 前申请权限。`pythonExecution` 和 `shellExecution` 可分别申请。`typeScriptExecution` 由 Python 的 `Script.runTS` 申请，也可在「设置 → 脚本权限」设置。

`Script.run` 和 `ScriptSession.call` 共用同一对调用方 → 目标的授权决定。允许启动后，JavaScript 目标可以使用自身已获准的 API 权限，并按需申请尚未决定的权限。已经拒绝的 API 权限保持拒绝。

---

## `ScriptingApi`

可按脚本授予的能力标识符:

```ts
type ScriptingApi =
  | "calendar"
  | "reminders"
  | "alarms"
  | "contacts"
  | "location"
  | "homeKit"
  | "photos"
  | "health"
  | "clipboard"
  | "fileSystem"
  | "sqlite" // macOS
  | "cRuntime"
  | "objcRuntime"
  | "pythonExecution"
  | "shellExecution"
  | "typeScriptExecution"
```

`cRuntime` 用于通过 `FFI` 调用脚本自行声明的 C 函数。已有的授权同样允许脚本和依赖调用这些函数，包括可访问应用文件和硬件信息的函数。请在脚本清单中声明，或在绑定函数前调用 `await Script.requestAccess(["cRuntime"])` 并检查结果。即使关闭逐脚本权限总开关，也需要明确授权。此权限与 `objcRuntime` 分开管理。

`objcRuntime` 用于动态调用 Objective-C。使用 `getClass`、显式 `.send()` 或未声明的类和成员前，需在脚本清单中声明并获得授权，或先调用 `await Script.requestAccess(["objcRuntime"])` 并检查返回值。即使关闭逐脚本权限总开关，也需要明确授权。普通方式调用已声明的 UI API 无需此权限。可在「脚本权限」中撤销。

在 macOS 上，即使关闭逐脚本权限总开关，`sqlite` 也按脚本单独记录允许或拒绝。可以在「脚本权限」中撤销。数据库文件的访问还取决于文件权限以及该脚本已有权访问的目录。

---

## `Script.requestAccess(apis: ScriptingApi[]): Promise<ScriptingApi[]>`

申请脚本对一个或多个能力的访问,并 resolve 出最终被授予的能力集合。

- `apis` 必填,且必须是非空数组。传空数组或包含未知标识符时 promise 会 reject。
- 会对其中**尚未决定**的能力弹框申请,记住用户的选择,并在之后实际调用对应 API 时据此放行/拦截。
- 已经被允许或拒绝的能力不会再次弹框。若所有申请的能力都已决定,则不弹框。
- 在没有可呈现 UI 的环境(小组件、键盘、通知、分享扩展)中不弹框。
- 设备 API 的权限面板支持逐项设置，也可选择**全部允许**或**全部拒绝**。
- 各 API 的访问条件仍会在实际调用时独立校验。

```ts
const granted = await Script.requestAccess(["calendar", "reminders"])

if (granted.includes("calendar")) {
  // 现在可以直接使用日历 API,不会再触发首次使用弹框。
}
```

---

### macOS

从 Mac 主 App 启动的脚本沿用相同的按脚本授权机制。请求会处理 Mac 支持的权限，包括文件和 SQLite。使用同步 API 前，请先在脚本清单中声明所需权限，或调用并等待 `Script.requestAccess`。可以到「设置 → 脚本权限」查看和更改授权。个人数据还需要经过 macOS 系统授权。

## 声明所需权限

长按脚本并选择 **Required Permissions** 即可声明脚本所需的能力。已声明的能力会在脚本首次从 App 内运行时自动申请。
