`LanguageModelSession` 是 Scripting 提供的 Apple Intelligence 本地语言模型会话 API，用于调用 Foundation Models 框架 执行文本生成、结构化输出、流式响应等任务。

该 API 封装了系统级语言模型能力，支持：

* 本地 AI 推理（Apple Intelligence）
* JSON Schema 结构化输出
* 流式 token 输出
* 会话级资源管理与预热
* 可控生成参数

`LanguageModelSession` 是全局 API，不需要从 `scripting` 模块导入。

Mac 主 App 和小组件脚本使用同一个 `LanguageModelSession` API。运行需要 macOS 26 或更新版本、可用的 Apple Intelligence 模型和 Scripting PRO。可用 `LanguageModelSession.isAvailable` 查询系统模型是否就绪。

---

## 可用性

`LanguageModelSession.isAvailable` 返回布尔值。通过 `LanguageModelSession.availability` 查看系统模型的状态和不可用原因。

| 原因 | 含义 |
| --- | --- |
| `deviceNotEligible` | 设备不支持 Apple Intelligence。 |
| `modelNotReady` | 模型尚未就绪。 |
| `appleIntelligenceNotEnabled` | Apple Intelligence 尚未启用。 |
| `osNotSupported` | 当前 iOS、iPadOS 或 macOS 版本没有提供模型 API。 |
| `unknown` | 系统返回了暂未识别的状态。 |

如需检查语言支持，请传入 BCP 47 标识符调用 `LanguageModelSession.supportsLocale("zh-Hans")`。省略参数时检查当前区域设置。

```ts
const availability = LanguageModelSession.availability
if (availability.status === "unavailable") console.log(availability.reason)
```

---

## 创建会话

```ts
new LanguageModelSession(options?)
```

参数：

```ts
{
  instructions?: string
  tools?: readonly (LanguageModelTool | LanguageModelBuiltinTool)[]
}
```

说明：

* 创建一个新的语言模型会话
* `instructions` 用于提供系统级指令，控制模型行为（类似 system prompt）
* 指令在整个 session 生命周期中生效

示例：

```ts
const session = new LanguageModelSession({
  instructions: "你是一个专业的财务助手，输出结果必须准确"
})
```

---

## 调用工具

在会话的 `tools` 选项中注册工具。每项提供唯一的 `name`、`description`、对象类型的 `parameters` 和 `call`。参数使用和响应相同的 JSON Schema 支持范围。模型在 `respond` 或 `streamResponse` 期间决定是否调用工具。回调可以同步返回 JSON 值，也可以返回 Promise。

```ts
const catalog = [{ id: "A123", title: "停车券" }]
const session = new LanguageModelSession({
  tools: [{
    name: "lookup",
    description: "按编号查询目录条目",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    async call({ id }) {
      return catalog.find(item => item.id === id) ?? null
    },
  }],
})
const { content } = await session.respond("编号 A123 的条目叫什么？")
```

模型可以并发调用多个工具。回调抛出异常或 Promise 拒绝时，请求以 `code: "toolCallFailed"` 和 `toolName` 报错。会话同一时间处理一个请求。取消流或释放会话会取消当前原生请求，并结束对工具回调的等待。

---

## 发送图片

iOS、iPadOS 和 macOS 27 起，`respond` 和 `streamResponse` 支持 `images`。每项包含一个脚本 `UIImage` 和可选标签。图片需要模型支持 `capabilities.vision`，同时提供 schema 时还需要 `capabilities.guidedGeneration`。

在 iPhone、iPad 真机和 Mac 上，可在 `tools` 中注册 `"ocr"` 或 `"barcode"`，让模型调用 Apple 的 OCR 和条码工具。调用工具需要 `capabilities.toolCalling`，并且请求中的每张图要有唯一标签。在 iOS 模拟器注册这两种工具会收到 `unsupportedCapability`。

```ts
const session = new LanguageModelSession({ tools: ["ocr"] })
const result = await session.respond<{ isReceipt: boolean }>(
  "判断名为 screenshot 的图片是否是收据，需要时调用 OCR。",
  {
    images: [{ image: screenshot, label: "screenshot" }],
    schema: {
      type: "object",
      properties: { isReceipt: { type: "boolean" } },
      required: ["isReceipt"],
    },
  }
)
```

旧系统上的 `session.capabilities` 为 `undefined`。传入图片或注册内置图像工具会收到代码为 `osNotSupported` 的错误。可用 `LanguageModelSession.availability` 检查系统模型是否就绪。

---

## 属性

## isResponding

```ts
readonly isResponding: boolean
```

说明：

* 表示当前是否正在生成响应
* 可用于 UI 状态控制

---

## 预热模型

```ts
prewarm(promptPrefix?: string): void
```

说明：

* 提前加载模型资源
* 减少首次响应延迟
* 可选择缓存 prompt 前缀

参数：

```ts
promptPrefix?: string
```

示例：

```ts
session.prewarm("你是一个JSON解析助手")
```

适用场景：

* 用户即将发起 AI 请求
* 希望减少首次 token 延迟

---

## 生成响应

```ts
respond<T>(prompt, options?)
```

返回：

```ts
Promise<{
  content: string
  json: T | null
  usage?: LanguageModelUsage
}>
```

说明：

* 执行一次完整生成
* 传入 schema 时，`content` 返回系统生成的 JSON 文本，`json` 返回对应的结构化值。纯文本响应的 `json` 为 `null`。

参数：

```ts
{
  temperature?: number
  maxResponseTokens?: number
  images?: readonly LanguageModelImage[]
  toolCallingMode?: "allowed" | "disallowed"
  schema?: LanguageModelJSONSchema
}
```

参数说明：

* `temperature`

  * 0.0 ~ 1.0
  * 越高随机性越强
* `maxResponseTokens`

  * 最大生成 token 数，必须是正整数。
* `schema`

  * 支持 [JSON Schema 2020-12](https://json-schema.org/draft/2020-12) 的一组关键字。支持 `object`、`array`、`string`、`number`、`integer` 和 `boolean`。字符串和数值可用非空 `enum` 数组，数组使用单个 `items` schema。


在父对象的 `required` 数组中列出必填字段名。省略时所有字段均为可选。`description` 可选。可用 `additionalProperties: false` 声明封闭对象。模型只生成声明过的属性。不支持的关键字会报告 schema 路径。

迁移旧脚本时，移除属性内的 `required` 标志，把仍需必填的字段名列到父对象的 `required` 数组中。

---

## 结构化输出示例

```ts
const session = new LanguageModelSession()

const result = await session.respond(
  `解析以下收据：
  停车费
  会展中心
  2026-02-09 12:23:45
  ¥19
  信用卡支付`,
  {
    schema: {
      type: "object",
      description: "JSON结果",
      properties: {
        amount: { type: "number", description: "金额" },
        category: { type: "string", description: "类别", enum: ["停车", "餐饮", "其他"] },
        address: { type: "string", description: "地址" },
        isIncome: { type: "boolean", description: "是否是收入" }
      },
      required: ["amount", "category", "isIncome"]
    }
  }
)

console.log(result.content)
console.log(result.json)
```

---

## 流式响应

```ts
streamResponse(prompt, options?)
```

返回：

```ts
Promise<ReadableStream<string>>
```

说明：

* 以流方式生成文本
* 适用于聊天 UI 或逐 token 输出

参数：

```ts
{
  temperature?: number
  maxResponseTokens?: number
}
```

示例：

```ts
const stream = await session.streamResponse(
  "讲一个关于小狗的笑话",
  { temperature: 0.7 }
)

let fullText = ""

for await (const chunk of stream) {
  console.log(chunk)
  fullText = chunk
}
```

---

### 流式生成结构化结果

两种生成方法使用同一组选项 `temperature`、`maxResponseTokens` 和 `schema`。传入 schema 时，每个快照的 `content` 是 JSON 文本，`json` 是截至当时累积生成的部分值。字段和数组元素逐步出现，字符串可以暂时只有枚举值的前缀，数值也可能随快照更新。

```ts
const stream = await session.streamResponse<{ risk: "low" | "high"; score: number }>(
  "将这张截图判为低风险。",
  {
    schema: {
      type: "object",
      description: "截图风险",
      properties: {
        risk: { type: "string", description: "风险等级", enum: ["low", "high"] },
        score: { type: "number", description: "风险分数", enum: [1, 5] }
      },
      required: ["risk", "score"]
    }
  }
)

for await (const { json } of stream) console.log(json.risk, json.score)
```

---

## Token 用量与工具调用模式

iOS、iPadOS 和 macOS 27 起，`respond` 的 `usage` 给出本次响应的用量，`session.usage` 给出会话累计用量。字段包括 `inputTokens`、`cachedInputTokens`、`outputTokens`、`reasoningTokens` 和 `totalTokens`。

在 `streamResponse` 中设置 `streamFormat: "snapshot"` 可接收 `{ content, json, usage }` 对象。纯文本快照的 `json` 为 `null`。流式用量是当前响应截至该快照的累计值。默认情况下，流仍根据是否提供 schema 输出文本字符串或结构化快照。

```ts
const stream = await session.streamResponse("总结上一条结果。", {
  streamFormat: "snapshot",
  toolCallingMode: "disallowed",
})
for await (const { content, usage } of stream) {
  console.log(content, usage.totalTokens)
}
```

将 `toolCallingMode` 设为 `"allowed"`，模型可自行决定是否使用工具。设为 `"disallowed"`，本次请求禁用工具。默认值为 `"allowed"`。在 26 系列系统上，API 省略用量，显式请求任一选项时会报告 `osNotSupported`。

## 请求错误

错误包含可读消息和 `code`。常见代码包括 `invalidArgument`、`invalidSchema`、`osNotSupported`、`modelUnavailable`、`unsupportedCapability`、`sessionBusy`、`sessionDisposed`、`incompleteResponse`、`toolCallFailed`、`contextLimitExceeded` 和 `generationFailed`。非法 schema 的 `path` 是定位错误的 JSON Pointer，工具错误的 `toolName` 是出错的工具名。

---

## 释放资源

```ts
dispose(): void
```

说明：

* 释放语言模型会话资源
* 使用完成后建议调用
* 可减少内存占用

示例：

```ts
session.dispose()
```

---

## 完整示例

```tsx
import { Script } from "scripting"

console.present().then(() => {
  Script.exit()
})

async function run() {

  if (!LanguageModelSession.isAvailable) {
    console.log("当前设备不支持")
    return
  }

  const session = new LanguageModelSession({
    instructions: "你是一个结构化数据解析助手"
  })

  session.prewarm("解析收据")

  const result = await session.respond(
    "解析：停车费 会展中心 ¥19",
    {
      temperature: 0.2,
      schema: {
        type: "object",
        description: "JSON结果",
        properties: {
          amount: { type: "number", description: "金额" },
          category: { type: "string", description: "类别" }
        },
        required: ["amount", "category"]
      }
    }
  )

  console.log(result.json)

  const stream = await session.streamResponse(
    "讲一个关于小狗的笑话"
  )

  for await (const text of stream) {
    console.log(text)
  }

  session.dispose()
}

run()
```

---

## 使用建议

* 在需要多次调用时复用同一个 session
* 首次使用前调用 `prewarm` 可降低延迟
* 结构化数据建议使用 `schema` 以提高稳定性
* 长文本输出建议使用 `streamResponse`
* 完成后调用 `dispose` 释放资源
