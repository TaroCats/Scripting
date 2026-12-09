> 新建 Agent 聊天请使用 [ScriptingAgent](../../scripting_agent/zh.md)。将首条消息和附件传给 `openNewChat`，默认会在 Agent 页面打开可编辑的草稿。其独立的 `autoSend` 选项和权限要求详见 ScriptingAgent 文档。

原生 macOS 上，`Assistant.startConversation()`、`present()`、`stopConversation()` 和 `dismiss()` 均拒绝 Promise，错误信息指引脚本使用 `ScriptingAgent`。旧会话的两个状态属性始终为 `false`。以下生命周期适用于 iPhone 和 iPad。

Mac 上的 `startConversation({ message, autoStart: false })` 也会在创建会话前拒绝。配置 Provider、打开可见的脚本窗口或使用 `presentModelPicker()`，都不会启用这些旧会话方法；`isAvailable` 为 `true` 时，会话 UI 仍可能不可用。

原生 Mac 中，`ScriptingAgent.openNewChat()` 在 Agent 聊天打开或首条消息提交后返回自己的 `{ sessionId }`；iPhone/iPad 的 `Assistant.present()` 则等待旧聊天页面关闭。`Assistant.dismiss()` 和 `stopConversation()` 不会控制 Agent 聊天，应使用 ScriptingAgent API 管理其独立的会话生命周期。

Conversation API 用于**启动、控制和展示一个由系统托管的 Assistant 对话会话**。
该会话对应一个**完整的聊天页面（Chat Page）**，由 Scripting App 统一管理 UI、状态和模型交互。

与 `requestStreaming` / `requestStructuredData` 的区别在于：

* Conversation API 面向**交互式聊天体验**
* 系统负责消息发送、流式输出、Provider 切换、UI 渲染
* 开发者只需关注“何时开始 / 何时结束 / 是否展示”

---

## 会话生命周期概览

一个典型的会话生命周期如下：

1. `startConversation` —— 创建会话（可选自动开始）
2. `present` —— 展示 Assistant 聊天页面
3. 用户与 Assistant 进行交互
4. `dismiss` —— 临时关闭聊天页面（会话仍存在）
5. `present` —— 再次展示会话
6. `stopConversation` —— 结束会话并释放资源

重要约束：

* 每个运行中的脚本可以有一个活动会话。关闭聊天页面后，会话仍保留在内存中。停止会话或结束脚本时会释放它。
* 若已有会话在运行，再次调用 `startConversation` 会抛出错误
* 调用 `stopConversation` 会自动触发 `dismiss`

---

## startConversation

### API 定义

```ts
function startConversation(options: {
  message: string
  images?: UIImage[]
  autoStart?: boolean
  systemPrompt?: string
  modelId?: string
  provider?: Provider
  providerID?: string
}): Promise<void>
```

---

### 参数说明

#### options.message

* 类型：`string`
* 必填
* 会话的**初始用户消息**
* 相当于聊天页面中的第一条用户输入

---

#### options.images（可选）

* 类型：`UIImage[]`
* 会与 `message` 一起作为首条用户消息发送
* 适用于：

  * 图片分析
  * 拍照 / 截图后直接发起对话

---

#### options.autoStart（可选）

* 类型：`boolean`
* 默认值：`false`

行为说明：

* `true`：

  * 创建会话后立即开始生成回复
* `false`：

  * 仅创建会话，不自动发送
  * 通常配合 `present` 使用，由用户点击发送

---

#### options.systemPrompt（可选）

* 类型：`string`

说明：

* 若未提供：

  * 使用 Scripting Assistant 内置 system prompt
  * Assistant Tools 可用
* 若提供：

  * 完全替换默认 system prompt
  * **Assistant Tools 将不可用**

适用场景：

* 构建高度定制的聊天角色
* 禁用工具调用，仅使用纯模型能力

---

#### options.modelId（可选）

* 类型：`string`
* 指定本次会话使用的模型
* 用户仍可在聊天页面中手动切换模型（若 UI 允许）

---

#### options.provider（可选）

* 类型：`Provider`
* 指定默认 Provider
* 用户可在聊天页面中更改 Provider（若 UI 允许）

---

### 返回值

```ts
Promise<void>
```

* 会话创建成功即 resolve
* 若已有会话存在，将 reject

---

## present

### API 定义

```ts
function present(): Promise<void>
```

---

### 行为说明

* 展示当前会话对应的 Assistant 聊天页面
* 如果当前脚本尚未创建会话，或聊天页面已经展示，返回的 Promise 会被拒绝。
* 可在以下场景调用：

  * `startConversation` 之后首次展示
  * `dismiss` 后重新展示同一会话

---

### 返回值

```ts
Promise<void>
```

* 当聊天页面被用户关闭时 resolve

---

## dismiss

### API 定义

```ts
function dismiss(): Promise<boolean>
```

---

### 行为说明

* 关闭 Assistant 聊天页面
* **不会终止会话**
* 会话状态、历史消息仍保留

适用场景：

* 临时让出界面空间
* 页面跳转或多任务切换

---

### 返回值

```ts
Promise<boolean>
```

* `true`：已关闭正在展示的旧 Assistant 聊天页面
* `false`：没有正在展示的旧聊天页面（iPhone 和 iPad）

---

## stopConversation

### API 定义

```ts
function stopConversation(): Promise<void>
```

---

### 行为说明

* 彻底终止当前会话
* 自动调用 `dismiss`
* 清理会话状态与资源
* 结束后可再次调用 `startConversation` 创建新会话

---

### 返回值

```ts
Promise<void>
```

---

## 会话状态相关常量

### Assistant.isAvailable

```ts
const isAvailable: boolean
```

* 表示当前用户是否**具备使用 Assistant 的权限**
* 为 `true` 不代表当前平台支持会话 UI，请查看[平台支持表](../zh.md)
* 若为 `false`：

  * 所有 Conversation API 均不可用

---

### Assistant.isPresented

```ts
const isPresented: boolean
```

* 表示 Assistant 聊天页面当前是否处于展示状态

---

### Assistant.hasActiveConversation

```ts
const hasActiveConversation: boolean
```

* 表示当前是否存在一个活动会话
* 常用于防止重复调用 `startConversation`

---

## 使用示例

### 示例一：最常见的使用方式

```ts
await Assistant.startConversation({
  message: "帮我总结这篇文章的要点",
  autoStart: true
})

await Assistant.present()
```

---

### 示例二：创建会话但不自动发送

```ts
await Assistant.startConversation({
  message: "我们来讨论一下系统架构设计",
  autoStart: false
})

await Assistant.present()
// 由用户在 UI 中手动点击发送
```

---

### 示例三：暂时关闭，再次展示

```ts
await Assistant.startConversation({
  message: "分析这张图片",
  images: [image],
  autoStart: true
})

await Assistant.present()

// 用户关闭页面
await Assistant.dismiss()

// 稍后再次展示同一会话
await Assistant.present()
```

---

### 示例四：结束当前会话并重新开始

```ts
if (Assistant.hasActiveConversation) {
  await Assistant.stopConversation()
}

await Assistant.startConversation({
  message: "开始一个新的话题",
  autoStart: true
})

await Assistant.present()
```

---

## 使用建议与最佳实践

* 将 Conversation API 视为“**托管聊天界面**”
* 不要在同一业务流中混用 Conversation API 与 `requestStreaming`
* 在调用 `startConversation` 前检查 `hasActiveConversation`
* 若仅需要数据或一次性输出，应使用：

  * `requestStructuredData`
  * `requestStreaming`
* 若用户需要持续交互体验，应使用 Conversation API

---

## 设计边界说明

* Conversation API 不适合无 UI 场景
* 不适合后台自动化任务
* 不适合需要完全控制 Prompt / Token / 输出格式的场景


### 精确选择账号

在 options 中传入 `providerID`，可按稳定 ID 选择一个已配置账号；可以不传 `provider`，同时传入时必须匹配。未知或已删除的 ID 会报错，不会换号。通过 `await Assistant.getProviders()` 获取 ID 和模型信息，或在 Provider 面板复制 ID。仅传旧内置 `provider` 类型时，会选择该类型持久列表中的首个已配置账号。发现与模型选择器示例见 Assistant 总览。
