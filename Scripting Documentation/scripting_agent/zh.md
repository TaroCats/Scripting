# ScriptingAgent

已安装脚本的 `index.tsx` 可以直接使用全局 `ScriptingAgent`，无需导入。在 Mac 上，可从脚本库或前台脚本窗口启动。授权和确认在承载运行的窗口完成，会话在 App 的智能体工作区打开。按 Esc 可关闭授权提示，且不保存授权选择。iPhone 和 iPad 上的 `home_screen_default_ui.tsx`、`keyboard.tsx` 和 `intent.tsx` 也提供相同方法。先用 `typeof ScriptingAgent !== "undefined"` 检查全局是否存在，再检查所需方法。所有方法都返回 Promise，错误包含稳定的 `code` 和本地化的 `message`。

Home 脚本在承载它的窗口中打开页面。Intent 操作需要页面或确认时，可以请求系统转到 Scripting 前台继续。后台调用需提前授予对应权限。

键盘脚本需要开启「允许完全访问」。`openNewChat` 和 `openSession` 会保存原生交接请求，返回已接收的 `sessionId`，再打开 Scripting 展示聊天。此时返回表示交接已保存，App 仍会在展示或发送前检查请求。请求两分钟后过期；脚本安装、权限、工作区、模型连接、账号或所选技能发生变化，都可能导致请求无法接管。App 无法打开请求时，请在键盘中重新运行脚本。其他键盘方法在键盘存活期间直接执行，关闭键盘会取消尚未完成的操作。`run` 使用键盘进程可提供的工具，被中断后会保留已提交的进度。

| 方法 | 用途 |
| --- | --- |
| `listProviders()` | 列出已配置服务商的 ID、名称和模型信息。 |
| `setProvider(request)` | 一次确认创建或更新自定义服务商及其可选的中间件顺序。返回公开摘要，取消时返回 `null`。 |
| `getProviderMiddleware(providerId)` | 读取已保存的服务商连接的中间件顺序、可添加脚本和版本。 |
| `setProviderMiddleware(providerId, { revision, scriptNames })` | 确认并替换连接的完整中间件顺序。返回新状态，取消时返回 `null`。 |
| `listWorkspaces()` | 列出 App 托管的 Agent 工作区。默认工作区 ID 为 `default`。 |
| `createWorkspace(options?)` | 打开原生表单，可预填 `name`、`icon` 和 `color`。返回保存的工作区，取消时返回 `null`。 |
| `listSkills({ workspaceId?, includeDisabled? })` | 列出可用技能 ID。传入 `includeDisabled: true` 也会列出已安装但在该工作区停用的技能。 |
| `getSkill(id)` | 读取可管理技能的显示名称、描述、Markdown 指令和当前版本。 |
| `createSkill({ name, description, instructions })` | 在共享技能库创建由用户管理的 Markdown 技能。 |
| `updateSkill(id, { revision, changes })` | 更新传入的技能字段。收到 `conflict` 时重新读取技能。 |
| `deleteSkill(id)` | 每次删除都展示确认页面。成功移除返回 `true`，取消返回 `false`。 |
| `openNewChat(options?)` | 打开新的 Agent 聊天，返回 `{ sessionId }`。传入 `autoSend: true` 时，页面打开后立即发送初始消息。 |
| `run(options)` | 在后台开启新的 Agent 聊天，收到文本回复后返回 `{ sessionId, text }`。 |
| `listSessions({ workspaceId?, limit?, cursor? })` | 从新到旧列出已保存的普通 Agent 聊天。传入 `nextCursor` 取得下一页。 |
| `openSession(id)` | 打开指定的 Agent 聊天，返回 `{ sessionId }`。 |

服务商、工作区、技能列表与新聊天使用脚本权限 `scriptingAgent`。聊天历史使用 `scriptingAgentHistory`，会话标题可能包含首条消息的片段。读取或修改技能指令使用 `scriptingAgentSkills`。用户可以在 App 的脚本权限设置中查看和调整授权。

`setProvider` 接收 `{ operation: "create", config }` 或 `{ operation: "update", providerId, changes }`。配置包含 `name`、`baseURL`、`apiType`、`auth`、`models`。模型条目包含 `id` 和 `contextWindow`，也可以提供限制与能力信息。用 `defaultModelId` 指定服务商默认模型。传入 `models` 会替换原模型列表。变更端点或 API 类型时需显式传入 `auth`。含密钥的 HTTPS 端点使用 `{ type: "apiKey", apiKey }`，无需密钥的端点使用 `{ type: "none" }`。请从脚本的私有凭据存储取得密钥，服务商摘要仅返回公开字段。

使用 `openNewChat` 传入工作区 ID 与 `listProviders` 返回的服务商及模型 ID，选择 `chatSelectable: true` 的模型。省略 `model` 使用 Agent 默认选项。省略 `skillIds` 沿用工作区配置，传入空数组时本会话省略可选技能列表。选用的技能受工作区已有授权约束。

在 `index.tsx` 里，把使用 `await` 的调用放进 `async` 函数。下面的示例通过脚本窗口中的按钮打开草稿。

```tsx
import { Button, Navigation, Script } from "scripting"

async function openDraft() {
  const [provider] = await ScriptingAgent.listProviders()
  const model = provider?.models.find(model => model.chatSelectable)
  if (provider && model) {
    await ScriptingAgent.openNewChat({
      workspaceId: "default",
      model: { providerId: provider.id, modelId: model.id },
      initialMessage: { text: "请帮我整理这些笔记。" }
    })
  }
}

async function main() {
  await Navigation.present(<Button title="打开 Agent 草稿" action={openDraft} />)
  Script.exit()
}

main()
```

草稿可以包含 `{ type: "image", image }`，其中 `image` 是 `UIImage`，或 `{ type: "file", path }`，其中 `path` 是脚本可读取的本地绝对路径。用户可核对并编辑草稿，再点击发送。Agent 保存聊天后，这条会话会出现在历史中。

## 管理服务商中间件

创建服务商时，可以在 `config` 同级传入 `middleware: { scriptNames }`。更新时，在 `changes` 同级传入 `middleware: { revision, scriptNames }`。省略 `middleware` 时，新连接的中间件列表为空，已有连接沿用当前列表。传入空 `scriptNames` 清空列表。服务商和中间件变更在同一页面确认。

```ts
async function createLocalProvider(scriptNames: string[]) {
  return ScriptingAgent.setProvider({
    operation: "create",
    config: {
      name: "本地网关",
      baseURL: "http://127.0.0.1:8080/v1",
      apiType: "openAIChatCompletions",
      auth: { type: "none" },
      models: [{ id: "local-model", contextWindow: 32768 }]
    },
    middleware: { scriptNames }
  })
}

async function updateMiddleware(providerId: string, scriptNames: string[]) {
  const { revision } = await ScriptingAgent.getProviderMiddleware(providerId)
  return ScriptingAgent.setProviderMiddleware(providerId, { revision, scriptNames })
}
```

将 `listProviders` 返回的 ID 传给 `getProviderMiddleware`。`added` 按执行顺序返回，每项包含安装名 `scriptName`、显示名 `name` 和是否可用 `isAvailable`。`available` 列出符合条件且尚未添加的脚本，每项包含 `scriptName` 和 `name`。如果用户在脚本界面编辑列表，保存时使用打开列表时获得的 `revision`。也可使用 `Script.list({ entry: "agent_provider_middleware" })` 发现脚本，传入其返回的 `name`。

`scriptNames` 是完整的执行顺序。列表相同且所有绑定均可用时，直接返回当前状态。原样提交含有失效绑定的列表时，仍会校验该条目。`setProviderMiddleware` 支持已保存的内置和自定义连接。通过主 App 的脚本入口写入中间件，使用 `scriptingAgent` 权限。凡是使用这条连接的请求均按同一顺序执行。

中间件的安装名和顺序按连接 ID 保存在服务商设置目录下的 `agent-provider-middleware.json`。该文件跟随 Agent 设置的存储位置，选择 iCloud 或 WebDAV 后会随设置同步。各设备使用本机安装的同名脚本。设备上的脚本或入口不可用时，`isAvailable` 为 `false`，请求执行到该条目时会报中间件错误。

联合保存时，如果服务商保存失败且中间件版本仍与本次写入一致，Scripting 会恢复此前的列表。中间件文件无法读取或格式无效时会报 `storageUnavailable`。

无效参数或重复安装名报 `invalidArgument`。脚本未安装或缺少有效入口时，整次保存报 `middlewareUnavailable`，错误附带 `scriptName` 和 `reason`（`notInstalled` 或 `missingEntry`）。等待确认期间若列表版本、连接或安装身份变化，会报 `conflict`。请重新读取状态并确认新顺序后再提交。

## 自动发送首条消息

设置 `autoSend: true` 后，新聊天打开时会自动发送首条消息。提交后立即返回 `sessionId`，可以在页面查看回复并审批工具调用。键盘中会在保存交接请求后先返回 ID，再打开 App 提交消息。自动发送需要 `scriptingAgent` 和 `scriptingAgentRun` 两项权限。

```ts
async function sendNotes(notesPath: string) {
  return ScriptingAgent.openNewChat({
    autoSend: true,
    initialMessage: { text: "请总结这些笔记。", attachments: [{ type: "file", path: notesPath }] }
  })
}
```

## 从脚本或快捷指令运行 Agent

`run` 接收相同的 `workspaceId`、`model`、`skillIds` 和 `initialMessage` 选项，并使用 `scriptingAgentRun` 权限。通过快捷指令调用前，在 Scripting 中为脚本允许「发送 Agent 消息」。使用文件附件时按需授予「文件」权限。以下代码放在 `intent.tsx`，将回复交给快捷指令的下一步。

```ts
import { Intent, Script } from "scripting"

async function main() {
  try {
    const input = Intent.textsParameter?.[0] ?? "给我三个整理阅读清单的方法。"
    const { text } = await ScriptingAgent.run({ initialMessage: { text: input } })
    Script.exit(Intent.text(text))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    Script.exit(Intent.text(message))
  }
}

main()
```

自动发送和后台运行都需要文本或附件。Agent 斜杠命令可在聊天页面发送。后台运行在提交后最多等待 25 秒。需要审批的工具调用可在 Agent 中查看。子代理任务、后台或交互式 Shell 命令，以及本地 JavaScript 工具，需要在聊天中继续。`run` 提交后若失败，错误可能包含 `sessionId`，可用它在 Agent 历史中查找会话。常见运行错误包括 `needsUserInteraction`、`timedOut`、`noTextResponse`、`interrupted` 和 `providerFailure`。

技能改动会作用于共享技能库。技能列表中的 `isUserManaged` 标识支持 API 读取和编辑的包，其余技能可在 App 内管理。新建和编辑操作保留各工作区的选用设置。

历史的 `updatedAt` 是 Unix 毫秒时间戳。token 总量是已记录的非缓存输入、缓存读取、缓存写入和输出之和。用量为 `null` 表示没有可用的 token 记录。用量随会话保存，实际计费由服务商处理。

从 `Assistant.startConversation()` 和 `Assistant.present()` 迁移时，可以用 `ScriptingAgent.openNewChat()` 传入消息和图片，由用户在 Agent 页面发送。脚本内直接请求模型时，可继续用 `Assistant.requestStreaming()` 和 `Assistant.requestStructuredData()`。
