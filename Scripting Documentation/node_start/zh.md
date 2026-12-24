# Node.start

在 iPhone、iPad 和 Mac 的 Scripting 主 App 中，脚本可以直接调用全局 `Node.start()`，在独立线程运行 JavaScript 或 TypeScript 文件。作业可以使用支持的 Node 内置模块和已安装的 npm 依赖，例如用 `node:net` 启动 TCP 服务。需要展示界面时，请在调用脚本中使用 Scripting UI API。

在 iPhone 和 iPad 上，系统挂起 App 时，作业也会暂停。需要持续响应请求时，请保持 App 在前台运行。

## 启动作业

`Node.start(entry, options?)` 返回 `Promise<NodeJob>`。

| 参数 | 说明 |
| --- | --- |
| `entry` | 相对于脚本项目的路径，例如 `"./worker"` 或 `"./worker.ts"`。支持 `.ts`、`.js`、`.cjs` 和 `.mjs`。有多个匹配文件时，请指定扩展名。 |
| `options.execution` | 默认值为 `"background"`。 |
| `options.args` | 可选的字符串数组。入口通过 `process.argv[2]` 读取第一个参数。 |

入口支持 `import`、`import()` 和 `require()`。Scripting 会复用编译产物，源文件变更后按需重新编译。

作业启动后，Promise 返回句柄。若入口启动的是服务，通过服务自身的就绪事件判断何时可以连接。作业运行期间请保持调用脚本运行。脚本退出时，Scripting 会停止其启动的作业。

## 控制作业

- `await job.stop()` 停止作业，并等待资源关闭。正在执行的同步 JavaScript 会先结束当前调用，再完成清理。
- `await job.wait()` 返回 `ShellExecutionResult`，包含 `exitCode`、`cancelled`、`timedOut` 和 `output`。`output` 合并标准输出和标准错误，并有大小限制。通过 `exitCode` 判断启动后的执行是否成功。
- 入口路径无效或入口编译失败时，`Node.start()` 返回的 Promise 会被拒绝。

## 示例

在同一个脚本项目中，将 `hash.ts` 和 `index.tsx` 放在同一目录。运行 `index.tsx` 后会打印 `hello` 的 SHA-256 摘要。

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

内置模块的支持范围见 [Node API 兼容性指南](../node_compat/zh.md)。
