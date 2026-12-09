`Python` 全局对象可以从 JavaScript 或 TypeScript 运行 Python 代码片段和文件，与 Python 入口脚本共用内嵌解释器。

`Python.run` 和 `Python.runFile` 使用调用脚本的 `pythonExecution` 权限。开启按脚本申请权限时，首次调用会为尚未设置的权限弹窗。被拒绝时，调用在执行前以 `SCRIPT_API_ACCESS_DENIED` 失败。

## macOS

每次调用都会在 Scripting 的沙盒中启动随包的 CPython 3.13.11 子进程。导入的模块、变量和环境修改仅对本次调用有效。工作目录默认为脚本项目，可用 `options.cwd` 选择项目内的目录。关闭脚本会取消其子进程。Mac 随包提供标准库、SQLite 和 SSL。NumPy 随 iOS/iPadOS 运行时提供。

打开**工具 → Python 包**可从 PyPI 安装纯 Python 包，例如 `six==1.17.0`。包及其依赖都需要提供适用于 Python 3.13 的跨平台 wheel。安装内容保存在本机，`index.py`、`Python.run` 和选择 `runtime=python` 的 Agent Shell 工具都可导入。可从包的快捷菜单删除它。

Python 项目请在现有 `script.json` 中将 `entry` 设为 `"index.py"`。库卡片及普通项目运行操作会使用当前所选库中配置的入口，以项目源目录为工作目录，并跳过 npm 安装。与 iPhone、iPad 一样，从卡片启动后会显示该次进程的控制台。可在“运行中的脚本”中重新打开控制台，使用“停止脚本”或运行中条目的关闭操作停止进程。关闭控制台后进程继续运行；完成输出和失败信息沿用原运行日志。

需要可见脚本窗口的交互调用使用该次进程已打开的控制台。没有可见脚本窗口时，继续返回原有的不可用或无法提示结果。Mac Python 可在原执行线程使用 `ScriptSession.call(name, message, timeout=30000)` 调用已安装的 JavaScript、TypeScript 或 Python 服务。已安装的 Python 项目可在 `index.py` 中通过 `ScriptSession.serve` 注册同步处理函数。在 Mac 上，可从可见的 Python 控制台通过 `Script.run` 调用已安装的 JavaScript、TypeScript 或 Python 脚本并等待它退出时返回的值。

Mac 上的 Python `Device` 命名空间与 `Storage` 复用同一条本地 RPC 连接。无需打开脚本窗口，即可读取 `Device.systemName`（`"macOS"`）、机型、系统版本、区域、电池、屏幕和外观属性。返回值沿用 Mac 的 JavaScript `Device` API：设备方向为 `"unknown"`，方向标志均为 `False`；没有内建电池时，电池状态和电量分别为 `"unknown"`、`-1`。macOS 不支持 `Device.proximityState`，读取时会抛出 `RuntimeError`。未绑定 JavaScript 脚本窗口时，屏幕和外观取当前主显示器与 App 外观。

## iOS 与 iPadOS

iOS 和 iPadOS 的内嵌运行时包含 [NumPy](scripting://doc?title=NumPy)，可用于数组计算和线性代数。

每次 `Python.run` 调用都使用新的顶层变量。解释器会在调用间保留，并可能复用已导入的库。请在 `code` 中写明本次使用的导入和计算。

`Shell.run` 与 `Python.run` 共享同一条串行队列:其中一个执行时,其他调用排队等待。内嵌 Python 解释器与 `ios_system` 共享全局状态(env 变量、`sys.modules`),不可并发执行。

> 当前版本**不支持** `options.timeout` —— 长时运行的 Python 片段会阻塞后续的 `Shell.run` / `Python.run` 调用直到结束。如有需要请在代码内自行实现超时逻辑。

---

## 方法

### `Python.run(code, options?): Promise<{ output, exitCode }>`

执行一段 Python 代码。代码退出时返回。

```ts
function run(code: string, options?: ShellRunOptions): Promise<{
  output: string
  exitCode: number
}>
```

#### `ShellRunOptions`

| 名称            | 类型                       | 必填 | 说明 |
| --------------- | -------------------------- | ---- | ---- |
| cwd             | string                     | 否   | 代码片段的工作目录(Python 内 `os.getcwd()`)。调用结束后恢复。 |
| env             | Record<string, string>     | 否   | 本次调用的额外环境变量，Python 的 `os.environ` 和原生代码均可读取。 |
| queryParameters | Record<string, string>     | 否   | 便利字段 —— 序列化为 JSON 后以 `os.environ["SCRIPTING_QUERY_PARAMETERS"]` 暴露。等同于 `Script.queryParameters`。 |
| timeout         | number                     | 否   | 当前版本**不生效**(保留供与 `Shell.run` 接口对齐)。 |

#### 返回值

| 名称      | 类型    | 说明 |
| --------- | ------- | ---- |
| output    | string  | 代码片段的 stdout + stderr 合并输出。 |
| exitCode  | number  | 成功为 `0`。非零值(例如脚本抛出未捕获异常)以 resolve 返回,不会 reject;只有参数缺失才 reject。 |

JavaScript 的返回值还包含 `timedOut` 和 `cancelled`，两项均为 `false`。

---

### `Python.runFile(path, options?)`

以 `__main__` 运行 Python 文件。可以传绝对路径，或传相对于 `options.cwd` 的路径。Python 优先从文件所在目录查找导入。选项和返回值与 `Python.run` 相同。

重新运行 Python 文件（包括 Python 入口脚本）时，会重新加载文件所在目录及其子目录中的普通 Python 源码模块。已安装的包、原生扩展及其父包会保留。传入 `cwd` 时，`Python.run` 也会刷新该目录下的本地源码模块。

如果项目中已有 Python 字节码缓存，Python 仍按自身规则校验缓存。

### 调用原生函数

`ctypes` 会在 Scripting 进程内调用原生代码。C 函数签名错误或指针无效可能直接终止 App，此时 Python 无法抛出异常，JavaScript 也收不到执行结果。在 TypeScript 中做数值运算可以参考 [Accelerate 文档](scripting://doc?title=Accelerate)。

如果 App 进程在 Python 项目运行期间结束，重新打开 App 后，可在**脚本运行日志**查看项目及开始时间。该条记录说明运行发生中断，iOS 结束进程可能有多种原因。普通 Python 错误与退出码仍显示在原有运行输出中。

---

## 示例

### 基本片段

```ts
const r = await Python.run("print(1 + 2)")
console.log(r.output)   // "3\n"
console.log(r.exitCode) // 0
```

### 读取参数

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

### 使用 Python 库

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

### 处理错误

```ts
const r = await Python.run("raise RuntimeError('boom')")
if (r.exitCode !== 0) {
  console.log("代码片段失败:")
  console.log(r.output) // 含 Python traceback
}
```

### 工作目录

```ts
const r = await Python.run("import os; print(os.listdir('.'))", {
  cwd: "/tmp",
})
console.log(r.output) // /tmp 下的内容
```
