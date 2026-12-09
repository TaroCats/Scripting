The `Shell` global runs shell commands in main-app scripts on iPhone, iPad and Mac. The JavaScript signature and result fields are the same on each platform. On iPhone and iPad it uses the embedded `ios_system` runtime; on Mac it runs `/bin/sh -c` in a native process.

`Shell.run` uses the calling script’s `shellExecution` permission. When it is undecided and per-script permission is on, the first call asks for permission. A denied call rejects with `SCRIPT_API_ACCESS_DENIED` before execution.

Choose when to capture a script view. [Script screenshots](scripting://doc?title=Script%20Screenshots)

On iPhone and iPad, **available commands are limited to what `ios_system` ships**: basic file / text / network utilities (`ls`, `cp`, `mv`, `rm`, `cat`, `echo`, `grep`, `sed`, `awk`, `cut`, `sort`, `uniq`, `head`, `tail`, `wc`, `find`, `xargs`, `tar`, `gzip`, `curl`, `scp`, `sftp`, `ssh`, `python`, ...) plus supported shell syntax. Unbundled tools and arbitrary binaries supplied by a script cannot run.

On Mac, commands depend on the executables available to the app and its `PATH`. This is a non-interactive command: stdin is closed and output is returned when it finishes. It does not open a terminal or provide the Agent Shell panel's interactive controls. The working directory must remain inside the script project, including after resolving symlinks. Shell access does not grant access to additional folders; the process remains subject to the app's existing sandbox and user-granted file access.

On iPhone and iPad, bundled `ios_system` commands share the serial execution queue with `Python.run`. Mac shell commands run as independent processes and do not use this queue. When the script exits or the app terminates, its running Mac shell processes are cancelled and their process groups are cleaned up.

---

## Bundled Python in the Mac Agent

To run a Python file with the Agent Shell tool, use `action=exec`, `runtime=python` and `argv=["index.py", "hello world", ""]`. The bundled interpreter receives two script arguments, including the empty string. For a snippet, use `argv=["-c", "import sys; print(sys.version)"]`.

Agent Shell approval applies. The working directory defaults to the Agent workspace. Use `cwd` for a folder inside it. The batch tool uses the configured Shell environment and returns the combined output and exit code. Its default timeout is 120 seconds. In a shell command, pipeline or interactive terminal, the shell resolves `python` using its own `PATH`.

## Methods

### `Shell.run(command, options?): Promise<ShellExecutionResult>`

Execute a shell command. Returns when the command exits or the timeout is reached. Non-zero exit codes resolve normally. Permission denial rejects the promise before execution. On Mac, invalid command/environment strings, an inaccessible working directory or process-launch failure resolve with a non-zero exit code and a message in `output`.

```ts
function run(command: string, options?: ShellRunOptions): Promise<ShellExecutionResult>
```

#### `ShellRunOptions`

| Name            | Type                       | Required | Description |
| --------------- | -------------------------- | -------- | ----------- |
| cwd             | string                     | No       | On iPhone/iPad, relative paths and `~/` resolve against the documents directory. On Mac, defaults to the script project; relative paths and `~/` resolve against that project, and absolute paths must remain inside it. |
| timeout         | number                     | No       | Maximum execution time in seconds. Defaults to `120`. When exceeded, the command is killed and the promise resolves with `timedOut: true`. |
| env             | Record<string, string>     | No       | Extra environment variables for this invocation. On Mac, they override the app process's inherited environment without changing it. |
| queryParameters | Record<string, any>        | No       | JSON-compatible key/value pairs exposed through `SCRIPTING_QUERY_PARAMETERS`. Values retain their JSON types. Mirrors `Script.queryParameters` for ad-hoc commands. |

#### `ShellExecutionResult`

| Name      | Type    | Description |
| --------- | ------- | ----------- |
| output    | string  | Combined stdout + stderr produced by the command. |
| exitCode  | number  | Process exit code. `0` means success. Non-zero values are surfaced as resolved promises (no rejection), so the caller can handle expected non-zero exits (e.g. `grep` finding no matches). |
| timedOut  | boolean | `true` when the command was killed because it exceeded `options.timeout`. |
| cancelled | boolean | `true` when the command was cancelled by the host. |

---

## Examples

### Basic command

```ts
const r = await Shell.run("echo hi && pwd", { cwd: "." })
console.log(r.output)   // "hi" followed by the working directory
console.log(r.exitCode) // 0
```

### Handling non-zero exits

```ts
const r = await Shell.run("grep -q needle haystack.txt")
if (r.exitCode === 0) {
  console.log("found")
} else if (r.exitCode === 1) {
  console.log("not found")
} else {
  console.log("error:", r.output)
}
```

### Passing parameters via env

```ts
const r = await Shell.run("echo $GREETING", {
  env: { GREETING: "hello world" },
})
console.log(r.output) // "hello world\n"
```

### Sharing parameters with `Script.queryParameters`

This example uses the bundled iPhone/iPad `python` command. On Mac, use an available executable that can read the environment variable.

```ts
const r = await Shell.run('python -c "import os, json; print(json.loads(os.environ[\\"SCRIPTING_QUERY_PARAMETERS\\"]))"', {
  queryParameters: { name: "Alice", count: "3" },
})
console.log(r.output) // "{'name': 'Alice', 'count': '3'}\n"
```

### Detecting a timeout

```ts
const r = await Shell.run("sleep 30", { timeout: 2 })
if (r.timedOut) {
  console.log("killed by timeout")
}
```
