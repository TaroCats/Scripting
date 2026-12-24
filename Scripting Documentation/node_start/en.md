# Node.start

In the main Scripting app on iPhone, iPad, and Mac, call the global `Node.start()` to run a JavaScript or TypeScript file on a separate thread. The job can use supported Node built-ins and installed npm packages. For example, you can start a TCP server with `node:net`. Use Scripting UI APIs in the calling script.

On iPhone and iPad, jobs pause when the system suspends the app. Keep the app in the foreground if your server needs to respond continuously.

## Start a job

`Node.start(entry, options?)` returns a `Promise<NodeJob>`.

| Argument | Description |
| --- | --- |
| `entry` | A path relative to the script project, such as `"./worker"` or `"./worker.ts"`. Supported extensions are `.ts`, `.js`, `.cjs`, and `.mjs`. Specify the extension when several files match. |
| `options.execution` | Defaults to `"background"`. |
| `options.args` | An optional array of strings. The entry reads the first argument at `process.argv[2]`. |

The entry supports `import`, `import()`, and `require()`. Scripting reuses compiled output and compiles files as needed when their source changes.

The promise resolves when the job is started. To tell when a service is ready, use the service's own readiness event. Keep the calling script running while its job is active. When the script exits, Scripting stops its jobs.

## Control the job

- `await job.stop()` stops the job and waits for its resources to close. Synchronous JavaScript returns from the current call before cleanup can finish.
- `await job.wait()` returns a `ShellExecutionResult` with `exitCode`, `cancelled`, `timedOut`, and `output`. The output combines stdout and stderr and has a size limit. Check `exitCode` for failures after startup.
- An invalid entry path or an entry compilation error rejects `Node.start()`.

## Example

Create `hash.ts` alongside `index.tsx` in the same script project. Run `index.tsx` to print the SHA-256 digest of `hello`.

`index.tsx`

```ts
import { Script } from "scripting"

async function main() {
  try {
    const job = await Node.start("./hash", { args: ["hello"] })
    const result = await job.wait()
    if (result.exitCode !== 0) {
      console.error(result.output)
      return
    }
    console.log(result.output.trim())
  } catch (error) {
    console.error(error)
  } finally {
    Script.exit()
  }
}

void main()
```

`hash.ts`

```ts
import { createHash } from "node:crypto"

const input = process.argv[2] ?? "hello"
console.log(createHash("sha256").update(input).digest("hex"))
```

See the [Node API compatibility guide](../node_compat/en.md) for the built-in modules.
