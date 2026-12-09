# ScriptSession（Python）

使用 `from scripting import ScriptSession` 导入。已安装的 Python 项目可在 `index.py` 注册同步处理函数。JavaScript、TypeScript 和 Python 调用方共用 PRO 权益检查、授权、超时和串行请求队列。Mac 在原来的索引脚本进程中执行回调，多次调用之间保留 Python 状态。

在 Mac 上，如果只需调用一次，可从可见的 Python 控制台使用 `Script.run` 启动已安装的 JavaScript、TypeScript 或 Python 脚本，由目标调用 `Script.exit(value)` 返回结果。详见 [Script（Python）](scripting://doc?title=Script%20%28Python%29)。

## 提供 Python 服务

新建名为 `Counter` 的 Python 脚本，把以下代码放到它的 `index.py` 中：

> ```python
> from scripting import ScriptSession
>
> count = 0
>
> def handle(message, request):
>     global count
>     if not isinstance(message, dict) or message.get("command") != "increment":
>         raise ValueError("Expected the increment command")
>     count += 1
>     return {"count": count, "caller": request["caller"]["name"]}
>
> session_id = ScriptSession.serve(handle)
> ```

`serve(handler)` 注册一个接收 `(message, request)` 的同步函数，并返回注册 ID。函数的返回值就是本次应答。回调的 `request` 包含 `id`、`source`（`"scriptSessionCall"`）以及 `caller`（含 `name` 和 `env`）。

注册后让入口文件执行到末尾即可。实例会保留回调和状态，空闲时释放解释器，让其他 Python 代码继续执行。

## 调用服务

> ```python
> from scripting import ScriptSession
>
> reply = ScriptSession.call("Counter", {"command": "increment"}, timeout=30000)
> print(reply["count"])
> ```

```typescript
const reply = await ScriptSession.call<{ count: number; caller: string }>({
  name: "Counter",
  message: { command: "increment" },
})
console.log(reply.count)
```

`call(name, message, timeout=30000)` 等待应答并返回其 JSON 值。消息与应答均使用 JSON 值。JSON 的 `null` 在 Python 中为 `None`。超时单位是毫秒，取 100–300000 之间的整数，包含启动、注册、排队和应答。请在原 Python 执行线程调用这些 API。

启动服务时，App 沿用 `Script.run` 的调用方 → 目标授权决定。服务就绪后，再次调用无需确认启动。已保存的阻止决定对就绪服务同样生效。可在**设置 → 脚本权限 → 脚本调用**查看决定。

## 注销、退出与错误

`unregister(session_id)` 清除注册。在 Mac 上，索引脚本已返回且最后一个服务已注销时，当前回调结束后 Python 进程退出。`Script.exit(value)` 或停止脚本会关闭实例并拒绝待处理调用。回调按顺序执行，超时不会撤销回调已接收的工作。在 iPhone 和 iPad 上，如果调用方的 Python 线程正在执行同步回调，回调返回或抛出异常后，调用方才会收到超时错误。

注销后，尚未收到回复的调用会得到 `SCRIPT_SESSION_CLOSED`。如果回调注销自己的服务，即使回调返回了值，调用方仍会收到该错误。

服务调用失败时，Python 会抛出 `RuntimeError`。可用 `getattr(error, "code", None)` 读取以下错误码：

| 错误码 | 含义 |
| --- | --- |
| `SCRIPT_INVOCATION_BLOCKED` | 脚本调用被授权决定阻止。 |
| `SCRIPT_SESSION_SERVER_NOT_REGISTERED` | 目标正在运行但未注册服务，或已错过注册期限。 |
| `SCRIPT_SESSION_TIMEOUT` | 调用超过期限。已经接收的工作不会回滚。 |
| `SCRIPT_SESSION_HANDLER_FAILED` | 回调处理请求时失败。 |
| `SCRIPT_SESSION_CLOSED` | 应答前服务已退出或注销。 |
| `SCRIPT_SESSION_SELF_CALL` | 串行服务尝试调用自身。 |

Python 在主 App 中支持 `serve`、`call` 和 `unregister`，回调须为同步函数。JavaScript 和 TypeScript 的同脚本扩展通信见[主脚本会话通信](scripting://doc?title=Main%20Script%20Sessions)。
