# Agent Provider 中间件

在已安装脚本项目的根目录添加 `agent_provider_middleware.tsx`。打开一条已保存的 Agent Provider 连接，进入「请求中间件」。从「可添加的中间件」选择脚本。「已添加的中间件」按执行顺序显示，可拖动排序，移除后脚本会回到可添加列表。使用这条连接的所有 Agent 共用这份列表。聊天、工具结果续轮、辅助模型、模型列表和用量查询都会经过中间件。辅助任务如果使用另一条连接，就执行那条连接配置的中间件。

用 `export default` 导出一个函数，或按顺序导出函数数组。入口在后台 JavaScript Worker 中运行，可使用 `Response` 和 `TextEncoder` 等标准 Worker API。将 handler 和辅助函数放在该入口文件中。中间件类型可全局使用。

```ts
export default async function (
  request: AgentProviderMiddlewareRequest,
  ctx: AgentProviderMiddlewareContext,
): Promise<AgentProviderMiddlewareResult> {
  if (ctx.purpose !== "modelDiscovery") return { kind: "pass" }

  return {
    kind: "rewrite",
    path: "/compat/models",
    headers: { set: { "X-Client": "my-agent" } },
  }
}
```

| 返回值 | 行为 |
| --- | --- |
| `pass` | 用当前请求继续执行。 |
| `rewrite` | 应用补丁，把改写后的请求交给下一项。 |
| `respond` | 结束这条链，把响应交给 provider 对应的解析器。 |

整条链走完后，Scripting 会发送最终请求。使用 `headers.set` 和 `headers.remove` 修改普通请求头，使用 `path` 和 `query` 修改同源目标，使用 `body` 替换 JSON 请求体。原生文件上传继续使用原文件。Provider 的 API key、OAuth 凭据和已保存的私密请求头由原生连接持有。

中间件的安装名和顺序写入服务商设置目录下的独立文件，跟随 Agent 设置的存储位置同步。各设备使用本机安装的同名脚本。脚本可以用 `ScriptingAgent.getProviderMiddleware` 和 `ScriptingAgent.setProviderMiddleware` 管理连接的中间件顺序，也可用一次 `ScriptingAgent.setProvider` 同时保存自定义服务商和中间件。参数和错误处理见 ScriptingAgent 文档。

## 发包前调用脚本

`ctx.callScriptSession(scriptName, message, options?)` 按安装名调用项目用 `ScriptSession.serve` 注册的处理函数。中间件可传入自己的项目名，直接调用本项目 `index.tsx` 注册的处理函数。中间件 Worker 和运行会话的脚本实例分别执行。调用其他项目时沿用脚本调用权限，目标已运行时也会检查。首次调用请在 App 前台授权。处理函数接收你传入的 JSON，并将 JSON 结果交回中间件。

以本地模型服务为例，在 Provider 连接中填写服务的固定地址和端口。如果服务无需鉴权，开启「无需 API Key」。脚本服务收到 `ensureReady` 时，按需启动监听，等到可以接收请求再应答。请把启动模型进程所需的权限授予服务脚本。示例中的 **Local Model** 项目同时包含中间件和 `index.tsx`，适用于读取模型列表和生成请求。

```ts
export default (async (_, ctx) => {
  const status = await ctx.callScriptSession<{ ready: boolean }>("Local Model", {
    command: "ensureReady",
    operation: ctx.operation,
    modelId: ctx.modelId ?? null,
  })
  if (!status.ready) throw new Error("本地模型服务未就绪。")
  return { kind: "pass" }
}) satisfies AgentProviderMiddleware
```

返回中间件结果或调用 `ctx.fetchProvider()`、`ctx.fetch()` 前，用 `await` 等待服务调用完成。消息和应答各限 64 KiB JSON。`options.timeout` 以毫秒为单位，默认 `30000`。中间件剩余执行时间可能缩短等待。停止 Provider 请求会取消这次等待，服务已接收的工作按服务自身的生命周期处理。`ScriptSession.serve` 的用法见[主脚本会话通信](scripting://doc?title=Main%20Script%20Sessions)。

## 代发或接管请求

调用 `ctx.fetchProvider(patch?)`，用当前 Provider 的原生授权向同源地址代发，并用 `respond` 交回响应句柄。请求其他上游时，用 `ctx.fetch()` 传入脚本提供的请求头。需要为上游配置凭据时，在项目的 `index.tsx` UI 中提供设置并存入脚本自己的 Keychain。需要脚本准备鉴权请求头时，用 `ctx.callScriptSession()` 调用它的处理函数。

```ts
export default (async (request, ctx) => {
  if (ctx.purpose !== "chat" || ctx.protocol !== "openAIChatCompletions") {
    return { kind: "pass" }
  }

  const response = await ctx.fetch("https://gateway.example.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request.body),
  })
  return { kind: "respond", response }
}) satisfies AgentProviderMiddleware
```

发包后，返回响应或抛出错误。流式响应要符合当前 adapter 的格式。例如 OpenAI Chat Completions 聊天使用 SSE，模型列表使用 JSON。停止请求时，Worker 和正在进行的网络请求会一起取消。脚本错误会显示脚本名和失败阶段，上游 HTTP 错误会显示状态码。

## 判断请求用途

- `ctx.providerId` 标识已配置的连接。 `ctx.protocol` 表示请求协议，`ctx.modelId` 在选定模型时提供模型 ID。
- `ctx.purpose` 区分 `chat`、`subagent`、`assistant`、`title`、`compaction`、`vision`、`image`、`modelDiscovery` 和 `usage`。脚本可以对无需改写的用途返回 `pass`。
- `ctx.operation` 表示具体 HTTP 步骤，比如 `generate`、`listModels` 或 `uploadFile`。模型列表的每一页都会经过中间件链。
- `ctx.requestId` 标识一次逻辑请求。需要在同一会话中保持选择一致时，可以用可选的 `ctx.conversationId`。
