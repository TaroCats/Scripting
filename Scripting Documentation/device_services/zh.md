# DeviceServices

在 macOS 主 App 中，使用 `DeviceServices.connect` 通过 TCP 连接已有的 plist 服务。连接提供 `writePlist`、`readPlist` 和 `close`。连接局域网设备时，macOS 可能会请求访问本地网络。

`DeviceServices` 是 App 脚本主线程的全局 API，**不需要从 `scripting` 或 Node 包导入**。它提供原生设备服务连接、带长度前缀的 plist 消息。配对、TLS、签名和安装等流程由脚本自行组织，这里没有安装专用接口。

## plist 消息

以下完整示例需要将地址替换为你自己的 plist 回显服务：

```ts
async function main() {
  const connection = await DeviceServices.connect({
    host: "192.168.1.10", // 替换为实际服务地址。
    port: 12345,
    timeout: 10000,
  })
  try {
    await connection.writePlist({
      Request: "Echo",
      Payload: new Uint8Array([1, 2, 3]),
      CreatedAt: new Date(),
    }, { format: "binary" })
    console.log(await connection.readPlist({ timeout: 10000 }))
  } finally {
    await connection.close()
  }
}
main().catch(console.error)
```

`connect` 使用普通 TCP。每条消息由四字节大端长度和 XML/binary plist 组成；发送默认 binary。值支持字符串、有限数字、布尔值、`Date`、`Uint8Array`、数组和字符串键对象。安全整数读取为 `number`，超出 JavaScript 安全范围的整数无损读取为 `bigint`，支持有符号和无符号 64 位整数。`writePlist` 接受 −2^63 至 2^64−1 范围的 `bigint`；仍拒绝非安全 `number`、null、undefined、循环引用和函数。新消息头之前正常 EOF 返回 `null`；消息截断、格式错误会拒绝并关闭连接。

`maximumFrameBytes` 默认 1 MiB，范围 1024–8388608；嵌套最多 64 层、16384 个节点。超时单位毫秒，默认 30000，范围 1–300000。IO 超时或取消后应重新连接；同一连接每次只执行一个操作。

大整数显示请用 `String(value)`。`bigint` 不能与 `number` 直接混合运算，也不能直接传给 `JSON.stringify`；需要显式转换，例如 `JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value)`。转成 `number` 可能丢失精度。收到格式错误的 plist 时抛出 `ERR_DEVICE_PROTOCOL` 并关闭连接；发送值非法时抛出 `ERR_INVALID_ARG_VALUE`。

## 错误

错误含 `code`，例如 `ERR_DEVICE_CLOSED`、`ERR_DEVICE_BUSY`、`ERR_DEVICE_PROTOCOL`、`ERR_DEVICE_TIMEOUT`、`ERR_DEVICE_CANCELLED`。请按 code 处理，不匹配本地化文本。`close()` 始终可用于资源清理。

