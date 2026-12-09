# ScriptSession (Python)

Import `ScriptSession` with `from scripting import ScriptSession`. An installed Python project can register a synchronous handler in `index.py`. JavaScript, TypeScript and Python callers share the same PRO requirement, authorization, timeout and serial request queue. On Mac the handler runs in the original index process and keeps its Python state between calls.

For a one-time call from a visible Python console on Mac to an installed JavaScript, TypeScript or Python script, use `Script.run` and return the result with `Script.exit(value)`. See [Script (Python)](scripting://doc?title=Script%20%28Python%29).

## Provide a Python service

Create a Python script named `Counter` and put this in its `index.py`:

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

`serve(handler)` registers one synchronous function that accepts `(message, request)` and returns a registration ID. The callback's return value is the reply. Its `request` contains `id`, `source` (`"scriptSessionCall"`), and `caller` with `name` and `env`.

Let the entry file finish after registering. The instance keeps its callback and state between requests. While idle, it releases the interpreter so other Python code can run.

## Call a service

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

`call(name, message, timeout=30000)` waits for the reply and returns its JSON value. Use JSON values for both messages and replies. JSON `null` reaches Python as `None`. Pass an integer timeout from 100 to 300000 milliseconds. The deadline includes startup, registration, queueing and the reply. Call the Python API on the original Python execution thread.

The app uses the same caller → target decisions as `Script.run` when it starts a service. A ready service handles subsequent calls without another startup prompt. A saved block also applies to ready services. Review saved decisions under **Settings → Script Permissions → Script Calls**.

## End a service and handle errors

`unregister(session_id)` removes the registration. On Mac, once the index has returned and its last service is unregistered, the Python process exits after the current callback finishes. `Script.exit(value)` or stopping the script closes the instance and rejects pending calls. A timer expiring does not undo work the handler has accepted. Handlers run serially. On iPhone and iPad, when the caller's Python thread is executing a synchronous handler, it receives the timeout after the handler returns or raises.

Unregistering rejects outstanding calls with `SCRIPT_SESSION_CLOSED`. If a callback unregisters its own service, its caller gets that error even if the callback returns a value.

Python raises `RuntimeError` for service call failures. Read `getattr(error, "code", None)` to distinguish errors such as:

| Code | Meaning |
| --- | --- |
| `SCRIPT_INVOCATION_BLOCKED` | The call was blocked by a script call decision. |
| `SCRIPT_SESSION_SERVER_NOT_REGISTERED` | The target is running without a registered service, or missed its registration window. |
| `SCRIPT_SESSION_TIMEOUT` | The call deadline passed. The timeout does not undo accepted work. |
| `SCRIPT_SESSION_HANDLER_FAILED` | The handler failed while processing the request. |
| `SCRIPT_SESSION_CLOSED` | The service or its registration closed before replying. |
| `SCRIPT_SESSION_SELF_CALL` | A serial service tried to call itself. |

The Python API supports `serve`, `call`, and `unregister` in the main app. Use synchronous Python callbacks. The JavaScript and TypeScript same-script extension API is covered in [Main Script Sessions](scripting://doc?title=Main%20Script%20Sessions).
