The `Python` global runs Python code snippets and files from JavaScript or TypeScript. It uses the same embedded interpreter as Python index scripts.

`Python.run` and `Python.runFile` use the calling script’s `pythonExecution` permission. When it is undecided and per-script permission is on, the first call asks for permission. A denied call rejects with `SCRIPT_API_ACCESS_DENIED` before execution.

## macOS

Each call starts the bundled CPython 3.13.11 as a child process of Scripting. Imports, variables and environment changes last for that call. The default working directory is the script project. Set `options.cwd` to use a folder inside it. Closing the script cancels its child process. The Mac bundle includes the standard library, SQLite and SSL. NumPy is available in the iOS/iPadOS runtime.

Open **Tools → Python Packages** to install a pure Python package from PyPI, for example `six==1.17.0`. The package and its dependencies must offer platform-independent wheels for Python 3.13. Packages are stored on this Mac and can be imported by `index.py`, `Python.run`, and the Agent Shell tool with `runtime=python`. Use the package’s context menu to remove it.

For a Python project, set `entry` to `"index.py"` in its existing `script.json`. The library card and ordinary project run actions use that entry from the selected library. They run the project with its source directory as the working directory and skip npm installation. Starting from a card opens that process's console, as on iPhone and iPad. Select the project in **Running Scripts** to reopen its console; use **Stop Script** or its running-item close action to stop it. Closing the console leaves the process running. Completed output and failures are recorded in the existing run logs.

Interactive calls that require a visible script window use that process's open console. Calls without a visible script window keep their existing unavailable or cannot-prompt result. Mac Python can call an installed JavaScript, TypeScript or Python service with `ScriptSession.call(name, message, timeout=30000)` on the original Python execution thread. An installed Python project can provide a service by registering a synchronous handler with `ScriptSession.serve` in `index.py`. On Mac, a visible Python console can use `Script.run` to call an installed JavaScript, TypeScript or Python script and wait for its exit value.

Python’s `Device` namespace is available on Mac through the same local RPC connection as `Storage`. Use `Device.systemName` (`"macOS"`), model, system version, locale, battery, screen, and appearance properties without opening a script window. Values follow the Mac JavaScript `Device` API: device orientation is `"unknown"` and the orientation flags are `False`; a Mac without an internal battery reports `"unknown"` and `-1`. `Device.proximityState` is unavailable on macOS and raises `RuntimeError`. Screen and appearance values use the current main display and app appearance when no JavaScript script window is bound.

## iOS and iPadOS

The iOS and iPadOS runtime includes [NumPy](scripting://doc?title=NumPy) for array computations and linear algebra.

Each `Python.run` call starts with fresh top-level variables. The interpreter stays available between calls and may reuse previously imported libraries. Set up imports and computed values inside `code`.

`Shell.run` and `Python.run` share a single serial queue: while one is running, others wait. The embedded Python interpreter shares global state (env vars, `sys.modules`) with `ios_system`, so the two cannot run concurrently.

> The current version does **not** honor `options.timeout` — long-running Python snippets will block subsequent `Shell.run` / `Python.run` calls until they finish. Wrap your code with your own timeout logic if needed.

---

## Methods

### `Python.run(code, options?): Promise<{ output, exitCode }>`

Execute a Python code snippet. Returns when the snippet exits.

```ts
function run(code: string, options?: ShellRunOptions): Promise<{
  output: string
  exitCode: number
}>
```

#### `ShellRunOptions`

| Name            | Type                       | Required | Description |
| --------------- | -------------------------- | -------- | ----------- |
| cwd             | string                     | No       | Working directory for the snippet (`os.getcwd()` inside Python). Restored after the call. |
| env             | Record<string, string>     | No       | Extra environment variables visible in `os.environ` and to native code during the call. |
| queryParameters | Record<string, string>     | No       | Convenience field — serialized as JSON and exposed as `os.environ["SCRIPTING_QUERY_PARAMETERS"]`. Mirrors `Script.queryParameters`. |
| timeout         | number                     | No       | **Not honored** in the current version (kept for API parity with `Shell.run`). |

#### Result

| Name      | Type    | Description |
| --------- | ------- | ----------- |
| output    | string  | Combined stdout + stderr produced by the snippet. |
| exitCode  | number  | `0` on success. Non-zero values (e.g. when the snippet raises an unhandled exception) resolve normally; only argument validation errors reject the promise. |

The JavaScript result also includes `timedOut` and `cancelled`, both set to `false`.

---

### `Python.runFile(path, options?)`

Run a Python file as `__main__`. Use an absolute path or resolve a relative path against `options.cwd` when supplied. Python searches the file's directory first for imports. The result and options are the same as for `Python.run`.

Running a Python file again, including a Python index script, reloads ordinary Python source modules from the file's directory and its subdirectories. Installed packages, native extensions, and their parent packages stay loaded. `Python.run` also refreshes local source modules when you supply `cwd`.

When a project already contains Python bytecode caches, Python applies its usual cache validation rules.

### Calling native functions

`ctypes` calls native code inside the Scripting process. An incorrect C signature or invalid pointer can terminate the app before Python can raise an exception or JavaScript can receive a result. For numerical operations from TypeScript, see the [Accelerate documentation](scripting://doc?title=Accelerate).

When the app process ends while a Python project is running, open **Script Run Logs** after relaunch to see the project and its start time. The entry records an interruption. iOS can end a process for several reasons. Ordinary Python errors and exit codes still appear in the usual run output.

---

## Examples

### Basic snippet

```ts
const r = await Python.run("print(1 + 2)")
console.log(r.output)   // "3\n"
console.log(r.exitCode) // 0
```

### Reading parameters

```ts
const r = await Python.run(`
import os, json
qp = json.loads(os.environ["SCRIPTING_QUERY_PARAMETERS"])
print(f"hello {qp['name']}")
`, {
  queryParameters: { name: "Alice" },
})
console.log(r.output) // "hello Alice\n"
```

### Using a Python library

```ts
const r = await Python.run(`
import statistics
data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
print(f"mean={statistics.mean(data):.2f}")
print(f"stdev={statistics.stdev(data):.2f}")
`)
console.log(r.output)
// mean=5.50
// stdev=3.03
```

### Handling errors

```ts
const r = await Python.run("raise RuntimeError('boom')")
if (r.exitCode !== 0) {
  console.log("snippet failed:")
  console.log(r.output) // contains the Python traceback
}
```

### Working directory

```ts
const r = await Python.run("import os; print(os.listdir('.'))", {
  cwd: "/tmp",
})
console.log(r.output) // contents of /tmp
```
