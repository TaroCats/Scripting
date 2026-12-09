`Shell` 全局对象可在 iPhone、iPad 和 Mac 主 App 的脚本中执行 shell 命令，各平台的 JavaScript 签名和结果字段相同。iPhone 和 iPad 使用内置的 `ios_system` 运行时；Mac 使用原生进程执行 `/bin/sh -c`。

`Shell.run` 使用调用脚本的 `shellExecution` 权限。开启按脚本申请权限时，首次调用会为尚未设置的权限弹窗。被拒绝时，调用在执行前以 `SCRIPT_API_ACCESS_DENIED` 失败。

通过命令行选择截取脚本界面的时机。 [脚本截图](scripting://doc?title=Script%20Screenshots)

在 iPhone 和 iPad 上，**可用命令仅限于 `ios_system` 自带的子集**：基础的文件、文本和网络工具（`ls`、`cp`、`mv`、`rm`、`cat`、`echo`、`grep`、`sed`、`awk`、`cut`、`sort`、`uniq`、`head`、`tail`、`wc`、`find`、`xargs`、`tar`、`gzip`、`curl`、`scp`、`sftp`、`ssh`、`python` 等）及受支持的 shell 语法。未内置的工具和脚本随附的任意二进制不能运行。

在 Mac 上，可用命令取决于 App 能访问的可执行文件及其 `PATH`。命令以非交互方式执行：标准输入关闭，命令结束后返回输出。它不会打开终端，也不提供 Agent Shell 面板的交互控件。工作目录必须位于脚本项目内，解析符号链接后仍须满足此约束。Shell 权限不会增加文件夹访问权；进程仍受 App 原有沙盒和用户已授予的文件访问权限约束。

在 iPhone 和 iPad 上，内置 `ios_system` 命令与 `Python.run` 共用串行执行队列。Mac shell 命令使用独立进程，不进入此队列。脚本退出或 App 终止时，会取消该脚本正在执行的 Mac shell 命令并清理其进程组。

---

## 在 Mac Agent 中运行内置 Python

在 Agent 的 Shell 工具中，使用 `action=exec`、`runtime=python` 和 `argv=["index.py", "hello world", ""]` 运行 Python 文件。内置解释器会向脚本传入两个参数，包括最后的空字符串。执行片段可用 `argv=["-c", "import sys; print(sys.version)"]`。

执行前沿用 Agent Shell 审批。工作目录默认为 Agent 工作区，可通过 `cwd` 指定其中的文件夹。批处理使用已配置的 Shell 环境，返回合并输出和退出码，默认超时为 120 秒。Shell 命令、管道和交互终端中的 `python` 由 Shell 按自身的 `PATH` 查找。

## 方法

### `Shell.run(command, options?): Promise<ShellExecutionResult>`

执行一条 shell 命令，命令退出或触发 timeout 时返回。非零退出码以 resolve 形式回传。权限被拒绝时，在执行前 reject。在 Mac 上，非法命令或环境变量字符串、工作目录不可访问、进程启动失败均以非零退出码 resolve，并在 `output` 中给出原因。

```ts
function run(command: string, options?: ShellRunOptions): Promise<ShellExecutionResult>
```

#### `ShellRunOptions`

| 名称            | 类型                       | 必填 | 说明 |
| --------------- | -------------------------- | ---- | ---- |
| cwd             | string                     | 否   | iPhone/iPad 的相对路径和 `~/` 相对于 documents 目录解析。Mac 默认为脚本项目；相对路径和 `~/` 均相对于该项目解析，绝对路径也必须位于项目内。 |
| timeout         | number                     | 否   | 最长执行时间(秒)。默认 `120`。超时后命令被杀,Promise 以 `timedOut: true` resolve。 |
| env             | Record<string, string>     | 否   | 仅本次调用使用的额外环境变量。在 Mac 上覆盖继承自 App 进程的环境，不改变 App 进程本身的环境。 |
| queryParameters | Record<string, any>        | 否   | 可表示为 JSON 的键值对，通过 `SCRIPTING_QUERY_PARAMETERS` 环境变量传给命令，保留值的 JSON 类型。等同于临时命令版的 `Script.queryParameters`。 |

#### `ShellExecutionResult`

| 名称      | 类型    | 说明 |
| --------- | ------- | ---- |
| output    | string  | 命令的 stdout + stderr 合并输出。 |
| exitCode  | number  | 进程退出码。`0` 表示成功。非零值以 resolve 返回(不抛异常),便于处理预期内的非零退出(例如 `grep` 没找到匹配)。 |
| timedOut  | boolean | 命令因超出 `options.timeout` 被杀时为 `true`。 |
| cancelled | boolean | 命令被宿主取消时为 `true`。 |

---

## 示例

### 基本命令

```ts
const r = await Shell.run("echo hi && pwd", { cwd: "." })
console.log(r.output)   // "hi"，随后是工作目录
console.log(r.exitCode) // 0
```

### 处理非零退出

```ts
const r = await Shell.run("grep -q needle haystack.txt")
if (r.exitCode === 0) {
  console.log("找到了")
} else if (r.exitCode === 1) {
  console.log("没找到")
} else {
  console.log("出错:", r.output)
}
```

### 通过 env 传参

```ts
const r = await Shell.run("echo $GREETING", {
  env: { GREETING: "hello world" },
})
console.log(r.output) // "hello world\n"
```

### 与 `Script.queryParameters` 共用同一约定

此示例使用 iPhone/iPad 内置的 `python` 命令。在 Mac 上请使用可用且能够读取该环境变量的命令。

```ts
const r = await Shell.run('python -c "import os, json; print(json.loads(os.environ[\\"SCRIPTING_QUERY_PARAMETERS\\"]))"', {
  queryParameters: { name: "Alice", count: "3" },
})
console.log(r.output) // "{'name': 'Alice', 'count': '3'}\n"
```

### 检测超时

```ts
const r = await Shell.run("sleep 30", { timeout: 2 })
if (r.timedOut) {
  console.log("被超时杀掉")
}
```
