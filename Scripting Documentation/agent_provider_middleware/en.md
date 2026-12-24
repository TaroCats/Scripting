# Agent Provider Middleware

Add `agent_provider_middleware.tsx` at the root of an installed script project. Open a saved Agent provider connection and choose **Request Middleware**. Add scripts from **Available Middleware**. **Added Middleware** shows the execution order. Drag to reorder, or remove a script to return it to the available list. Every Agent that uses the connection shares this list. Request middleware applies to chats, tool continuations, auxiliary model requests, model discovery, and provider usage requests. When an auxiliary task uses a different connection, it follows that connection's middleware.

Export one function or an ordered array of functions with `export default`. The entry executes in a background JavaScript worker with standard worker APIs such as `Response` and `TextEncoder`. Put the handler and its helpers in this entry. Middleware types are global.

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

| Result | What happens |
| --- | --- |
| `pass` | Continues with the current request. |
| `rewrite` | Applies the patch and passes the updated request to the next handler. |
| `respond` | Ends the chain and gives the response to the provider's decoder. |

When the chain reaches the end, Scripting sends the final request. Use `headers.set` and `headers.remove` for ordinary headers, `path` and `query` for the destination on the same origin, and `body` to replace the JSON body. Native file uploads retain their file body. The provider's API key, OAuth credentials, and saved private headers stay with the native connection.

Scripting stores middleware names and order in a separate file alongside the Provider settings. The file follows the Agent Settings storage location, and each device uses the matching scripts installed locally. Use `ScriptingAgent.getProviderMiddleware` and `ScriptingAgent.setProviderMiddleware` to manage a connection's order from a script. A custom provider can also be saved with its middleware in one `ScriptingAgent.setProvider` call. See the ScriptingAgent documentation for the input and error cases.

## Call a script before sending

`ctx.callScriptSession(scriptName, message, options?)` calls the `ScriptSession.serve` handler of an installed project. The middleware worker can pass its own project's name and call the handler in that project's `index.tsx` directly. The worker and the instance hosting the service are separate. Calls to other projects follow the usual script-call permissions, including when the target is already running. Approve a first call in the foreground. The handler receives your JSON message and returns a JSON value for the middleware to use.

For a local model service, configure the provider with the service's fixed address and port. Enable **No API Key Required** if the service accepts unauthenticated requests. Have the service handle `ensureReady` by starting the listener if needed and replying only when it can accept requests. Grant the service script any permissions it needs to launch the model process. In this example, **Local Model** is the project containing both the middleware and `index.tsx`. The middleware works for model discovery and generation.

```ts
export default (async (_, ctx) => {
  const status = await ctx.callScriptSession<{ ready: boolean }>("Local Model", {
    command: "ensureReady",
    operation: ctx.operation,
    modelId: ctx.modelId ?? null,
  })
  if (!status.ready) throw new Error("The local model service is not ready.")
  return { kind: "pass" }
}) satisfies AgentProviderMiddleware
```

Await each service call before returning a middleware result or calling `ctx.fetchProvider()` or `ctx.fetch()`. Messages and replies are limited to 64 KiB of JSON. `options.timeout` is in milliseconds and defaults to `30000`. The remaining middleware execution time can shorten this wait. Stopping the provider request cancels its wait. Work already accepted by the service follows the service's own lifecycle. See [Main Script Sessions](scripting://doc?title=Main%20Script%20Sessions) for `ScriptSession.serve`.

## Forward or take over a request

Call `ctx.fetchProvider(patch?)` to send to the current provider's origin with its native authorization. Return the resulting response handle as `respond`. For a separate upstream, use `ctx.fetch()` with the headers supplied by your script. Give users a way to configure any credentials for that upstream in the project's `index.tsx` UI. Store them in the script's Keychain and use `ctx.callScriptSession()` if the middleware needs the script to prepare authentication headers.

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

Return a response or throw an error after sending. Streaming responses must use the format the current adapter expects. For example, an OpenAI Chat Completions chat response uses SSE, and a model list uses JSON. A stopped request cancels the worker and its in-flight network calls. Script errors name the script and the failed step. An upstream HTTP error keeps its status.

## Choose what to handle

- `ctx.providerId` identifies the configured connection. `ctx.protocol` describes the wire format, and `ctx.modelId` identifies the selected model when available.
- `ctx.purpose` distinguishes `chat`, `subagent`, `assistant`, `title`, `compaction`, `vision`, `image`, `modelDiscovery`, and `usage`. Return `pass` for purposes your script leaves alone.
- `ctx.operation` identifies the HTTP step, such as `generate`, `listModels`, or `uploadFile`. Each page of a model list goes through the chain.
- `ctx.requestId` identifies a logical request. Use `ctx.conversationId`, when present, to make consistent choices within a conversation.
