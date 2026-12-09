`CloudSharedData` 类让脚本读写一份基于 iCloud 的共享数据源,并与其他用户协同维护——例如一份宝宝成长记录,全家通过同一个脚本一起查看和录入。

数据存储在 CloudKit(归属者的 iCloud 私有数据库)并在协作者之间同步。需要用户已登录 iCloud;脚本需声明 `cloudSharedData` 权限。

原生 Mac App 使用与 iPhone、iPad 相同的 iCloud 数据源。同一 iCloud 账号和 CloudKit 环境可以使用原 store UUID 重新连接，每次安装中的脚本仍须获得访问授权。脚本库的本地/iCloud 存储偏好不会迁移或复制这些 CloudKit 数据。Mac 小组件脚本可以在主 App 中获得授权后使用数据源。

---

## 选择 store

在 iPhone、iPad 或原生 Mac 的主 App 中，可通过「连接共享数据」等按钮调用 `CloudSharedData.presentStorePicker()`。用户可以选择自己创建的 store、已接受邀请的 store，或创建一个新的。确认时会同时授权当前脚本访问所选 store。选择器只返回这一份概要，确认前关闭则返回 `null`。

```ts
async function connectStore() {
  const selected = await CloudSharedData.presentStorePicker({
    prompt: "选择用来保存家庭喂养记录的数据源。",
    defaultName: "家庭喂养记录",
    currentStoreId: Storage.get<string>("feedingStoreId") ?? undefined,
  })
  if (selected == null) return null
  Storage.set("feedingStoreId", selected.id)
  return new CloudSharedData(selected.id)
}
```

`allowCreate` 和 `inviteAfterCreate` 默认都是 `true`。创建成功后，用户可在系统邀请面板中选择分享方式。关闭邀请面板后仍会返回新建的 store。设 `inviteAfterCreate: false` 可跳过邀请，设 `allowCreate: false` 则只允许选择已有 store。返回的 ID 由脚本决定保存位置。

也可以继续使用从「iCloud Shared Data」设置或已接受的邀请获得的 UUID。选择器需要主 App 的前台窗口。Mac 使用活动且可见的脚本窗口，或启动脚本的脚本库窗口。隐藏脚本或没有窗口的菜单栏运行不能显示选择器或授权提示。iOS/iPadOS 小组件等受支持的扩展使用脚本在主 App 保存的 ID。

隔离靠「同意授权」而非结构:

* **按脚本/技能** —— 某脚本或技能第一次访问某 store 时,会弹框让用户为「该脚本 + 该 store」授权;拒绝则该 store 的所有调用都失败。授权可在「设置 → iCloud Shared Data」撤销。
* **跨用户** —— 由 CloudKit 和 Apple ID 保证。用户只能访问明确分享给自己、且已接受的 store。

---

## 创建实例

```ts
// UUID 来自「设置 → iCloud Shared Data」,或你接受的某次分享。
const store = new CloudSharedData("3F2504E0-4F89-41D3-9A0C-0305E82C3301")
```

### 读取 store 概要

主 App 或小组件可以调用 `CloudSharedData.storeInfo(id)` 更新已授权的 store 概要。返回值包含 `id`、`name`、`isOwner`、`permission` 和 `participantCount`。`permission` 是当前账号的权限，等于 `"readWrite"` 时可启用编辑。CloudKit 无法确定权限时，值为 `null`。`participantCount` 是当前账号可见的已加入人数，包含归属者。未分享时为 `1`，无法获取时为 `null`。

```ts
const storeId = Storage.get<string>("feedingStoreId")
const info = storeId == null ? null : await CloudSharedData.storeInfo(storeId)
const canEdit = info?.permission === "readWrite"
const showInvite = info?.isOwner === true
```

通过脚本授权后，store 已删除或账号已失去共享访问时返回 `null`。授权或 iCloud 请求失败会 reject。扩展无法弹出授权提示时，可先在主 App 授权。

### 检查和申请授权

`store.accessStatus()` 在本地读取脚本当前的有效授权，无需弹窗。返回 `"granted"`、`"denied"` 或 `"notDetermined"`。关闭全局授权提示时，无授权记录的 store 视为放行，已有的拒绝仍然生效。iCloud 登录和 store 是否可用由实际请求检查。

向用户说明用途后，可调用 `store.requestAccess()`。授权后返回 `true`，拒绝时返回 `false`。已有拒绝可在「iCloud Shared Data → Script Access」调整。需要提示且当前宿主无法显示时，以 `NO_UI_CONTEXT` 拒绝。

### 处理错误

CloudSharedData 错误带显示给用户的 `message` 和供代码判断的 `code`。脚本授权使用 `PERMISSION_DENIED` 或 `ACCESS_NOT_DETERMINED`，CloudKit 权限失败使用 `CLOUD_PERMISSION_DENIED`，仅归属者可用的操作使用 `NOT_OWNER`。其他错误码包括 `NO_UI_CONTEXT`、`ICLOUD_UNAVAILABLE`、`STORE_NOT_FOUND`、`NETWORK`、`INVALID_ARGUMENT`、`CHANGE_TOKEN_EXPIRED` 和 `UNKNOWN`。

---

## 目录语义(entries)

当多人各自追加或编辑独立记录时用键值条目——并发追加永不冲突。

```ts
// 归属者或任意协作者
await store.put("2026-06-20", { height: 75, weight: 9.2 })

const entry = await store.get("2026-06-20")
// entry?.value -> { height: 75, weight: 9.2 }

const all = await store.entries()
// [{ key: "2026-06-20", value: {...}, hasBlob: false }, ...]

await store.remove("2026-06-20")
```

导入或更新多条独立条目时用 `putMany()`。结果按输入顺序返回，每项状态为 `saved`、`failed` 或 `unknown`。失败和结果未知的条目包含 `code` 和 `message`。遇到未知结果，重试前先检查记录当前状态。无效条目和重复 key 会在批次开始写入前 reject，CloudKit 写入可能分批执行。

给条目附带二进制 blob:

```ts
const photo = Data.fromJPEG(image, 0.8)!
await store.put("first-smile", { note: "🙂" }, photo)
const e = await store.get("first-smile")
// e?.blob -> Data | null
```

同一个 key 再次写入会覆盖(后写者胜)。并发编辑*同一条*为后写者胜;追加或删除*不同* key 永不冲突。

### 条目作者与时间

`get(key)` 和 `entries()` 返回的每条记录都包含以下字段。时间是基于 CloudKit 服务端时间的 JavaScript `Date` 对象。

| 字段 | 含义 |
| ---- | ---- |
| `createdAt` | 条目首次保存的时间。 |
| `updatedAt` | 条目最近一次保存的时间。 |
| `creatorUserRecordId` | 创建者的用户记录 ID。 |
| `lastModifiedUserRecordId` | 最近一次保存者的用户记录 ID。 |
| `creatorDisplayName` | 创建者在当前分享中可见的本地化姓名。 |

不可用的字段为 `null`，旧版 Scripting 可能省略这些字段。可以用 `??` 提供默认值。用户记录 ID 可在同一个 CloudKit 容器环境内比较，`currentUserRecordId()` 返回当前登录用户在该环境中的 ID。

```ts
const myId = await store.currentUserRecordId?.()
for (const entry of await store.entries()) {
  const isMine = myId != null && entry.creatorUserRecordId === myId
  console.log(isMine ? "我" : entry.creatorDisplayName ?? "家庭成员")
}
```

这些字段描述一个 key 对应的整个 value，已有条目也适用。若一个日条目中有多笔事件，需要为每笔使用独立 key 才能分别记录作者。覆盖同一个 key 会保留创建者和创建时间，更新最后修改者和更新时间。删除后以同一个 key 重新写入会创建一条新记录。

### 分享参与者

`participants()` 返回当前分享中可见且有用户记录 ID 的参与者。每项包含 `userRecordId`、`displayName`、`isCurrentUser` 和 `isOwner`，其中 `displayName` 可以是 `null`。不同成员看到的列表可能不同。`shareInfo().participants` 继续提供显示名列表。

`resolveUser(id)` 可查询当前分享中的一位成员。成员可见但姓名不可见时返回 `{ displayName: null }`。查不到该 ID 时返回 `null`，例如对方已退出分享。

```ts
const entry = await store.get("2026-06-20")
const editorId = entry?.lastModifiedUserRecordId
if (editorId != null) {
  const editor = await store.resolveUser?.(editorId)
  console.log(editor?.displayName ?? "家庭成员")
}
```

给多条记录标注姓名时，可调用一次 `participants()`，按 `userRecordId` 匹配每条记录的创建者或最后修改者。

---

## 单文件语义

当整个 store 就是一份文档时,用文件接口(与目录语义并存):

```ts
await store.writeFile(Data.fromString(JSON.stringify(state))!)
const data = await store.readFile()
```

对文件的并发写入为后写者胜。

---

## 分享

```ts
// 归属者获取邀请链接。
const info = await store.share({ permission: "readWrite" })
// info.url -> 通过信息等发送

// 或唤起系统原生邀请面板(主 App、Share / 翻译 UI 扩展):
await store.presentShareSheet()

// 查看协作者 / 权限:
const current = await store.shareInfo()

// 停止分享(仅归属者):
await store.stopSharing()
```

邀请面板会复用已有共享，首次邀请时先创建私密共享。用户在系统面板中选择谁有权加入以及是否可以编辑。`presentShareSheet()` 仍接受旧版 `permission` 参数以兼容现有脚本。Mac 在活动的脚本窗口或启动脚本的脚本库窗口使用系统 iCloud 分享服务。

`share()` 可直接获取链接，并在需要时创建公开共享。如果已有私密共享，只有受邀者能用返回的链接加入。已接受分享的参与者调用时会收到 `NOT_OWNER`。使用 `storeInfo(id).isOwner` 判断是否显示邀请入口。`shareInfo().permission` 表示公开链接开启时的访问权限，`storeInfo(id).permission` 表示当前账号的访问权限。

`presentShareSheet()` 默认在面板显示时返回；Mac 在系统分享服务启动后返回。需要获取最终结果并在用户关闭后更新界面时，使用等待关闭选项。

```ts
const result = await store.presentShareSheet({ waitForDismissal: true })
console.log(result.status, result.shareInfo)
```

`unchanged` 表示关闭前未保存更改，`saved` 表示 CloudKit 已保存分享，`stopped` 表示已停止分享。最终保存失败时 reject。`shareInfo` 是关闭后的分享信息，已停止分享时为 `null`。

---

## 保持同步

```ts
// 拉取式:廉价地探测是否有变化,再重读。
if (await store.refresh()) {
  const all = await store.entries()
}

// 尽力通知，表示 store 可能已变化。
const unsubscribe = store.onChange(async () => {
  const all = await store.entries()
  // 更新你的界面
})
// 不再需要更新时调用 unsubscribe()。
```

`refresh()` 的游标存在当前进程内。需要跨进程保存数据时，首次调用 `changes()` 建立快照。每页用条目的稳定 `entryId` 和 `deletedEntryIds` 应用增量，成功后保存 token，随后传给 `changes(token)`。当 `hasMore` 为真时继续读取。使用有效 token 且无变化时，两个数组均为空。遇到 `CHANGE_TOKEN_EXPIRED` 时从新快照重建。token 只用于原 store 和 iCloud 账号。

回到前台或收到 `onChange()` 信号时，可以通过同一流程补拉。通知可能延迟、合并或丢失。结束观察后调用注销函数。

Mac 回调要求脚本仍存活，且 App 实际收到 CloudKit 变化信号；App 退出后不执行 JS 回调。重新打开或回到前台后应主动刷新，`onChange()` 不能代替读取增量。Mac 脚本结束时会自动解除其观察注册。

增量页会返回 CloudKit 可用的时间和作者 ID。需要显示姓名时，可以调用一次 `participants()` 为多条记录匹配显示名。

## 宿主支持

表中区分可用路径和真机实测范围。访问 store 需要 iCloud 和脚本授权。

| 宿主 | 已授权后读写 | 首次授权 | 数据源选择器 | 分享面板 | 变化信号 |
| --- | --- | --- | --- | --- | --- |
| iPhone 或 iPad 主 App 前台 | 真机已验证 | 真机已验证授权提示 | iPad 已验证选择流程 | 已验证原有面板。等待关闭需真机验证 | 已在前台观察到回调 |
| 原生 Mac 主 App 前台 | CloudKit 实测待验 | 原生窗口提示，待验 | 原生窗口选择器，待验 | 系统 iCloud 分享服务，待验 | 宿主送达与实测待验，可主动读取增量 |
| Mac 小组件 | 使用已有授权。真机待验证 | 在主 App 中授权 | 需要主 App | 需要主 App | 时间线运行时主动拉取变化 |
| iOS/iPadOS Widget | 使用已有授权。真机待验证 | 在主 App 中授权 | 调用会拒绝 | 无呈现上下文 | 送达待验证。可在时间线刷新时主动拉取 |
| 键盘、通知、Intent | 真机待验证 | 无 UI 的运行在主 App 中授权 | 主 App 前台以外会拒绝 | 需要呈现上下文。真机待验证 | 送达待验证 |
| 分享与翻译 UI 扩展 | 真机待验证 | 需要呈现上下文。真机待验证 | 调用会拒绝 | 有呈现上下文时支持。真机待验证 | 送达待验证 |

---

## 方法

| 方法 | 说明 |
| ---- | ---- |
| `CloudSharedData.presentStorePicker(options?)` | 在主 App 前台选择或创建 store，返回概要，取消时返回 `null`。 |
| `CloudSharedData.storeInfo(storeId)` | 读取已授权的 store 概要，store 已不可用时返回 `null`。 |
| `new CloudSharedData(storeId)` | 按 UUID 连接到一个 store(在设置里创建,或别人分享给你)。 |
| `accessStatus()` / `requestAccess()` | 检查本地脚本授权，或请求访问。 |
| `put(key, value, blob?)` | 写入/覆盖一条条目。 |
| `putMany(items)` | 批量写入并返回逐条结果。 |
| `get(key)` | 读取一条条目,或 `null`。 |
| `remove(key)` | 删除一条条目。 |
| `entries()` | 列出全部条目及 `hasBlob`。使用 `get()` 读取附件内容。 |
| `currentUserRecordId()` | 获取当前 iCloud 账号的用户记录 ID。账号不可用时返回 `null`。 |
| `writeFile(data)` | 覆盖 store 的单文件数据。 |
| `readFile()` | 读取单文件数据,或 `null`。 |
| `refresh()` | 自上次调用以来有变化则返回 `true`。 |
| `changes(since?)` | 分页取得变更条目和删除标识。 |
| `onChange(callback)` | 观察远端变化;返回注销函数。 |
| `share(options?)` | 开始/获取分享;返回含链接的分享信息。 |
| `presentShareSheet(options?)` | 唤起系统原生邀请面板。传 `waitForDismissal: true` 可在关闭后获取结果。 |
| `shareInfo()` | 当前分享信息,或 `null`。 |
| `participants()` | 列出用户记录 ID 可见的参与者。store 不存在或未分享时返回 `[]`。 |
| `resolveUser(userRecordId)` | 在当前分享中按用户记录 ID 查询可见参与者。 |
| `stopSharing()` | 停止分享(仅归属者)。 |

---

## 说明

* 需登录 iCloud；脚本需声明 `cloudSharedData` 权限。
* 加入他人分享的 store 时，在 Scripting 打开分享链接并点击 Accept。接受后，store 会出现在选择器和「工具 → iCloud Shared Data」中。
* 不再观察时务必调用 `onChange` 返回的注销函数。
