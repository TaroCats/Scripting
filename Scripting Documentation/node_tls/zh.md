# TLS 套接字与服务端（`tls` / `node:tls`）

## 导入方式与完整示例

从内置 `node:tls` 导入 `connect`（也可写 `tls`），不需要安装 npm 包，也不从 `scripting` 导入。请在可联网的 App 普通脚本中运行完整示例：连接真实 HTTPS 服务 `example.com:443`，证书验证通过后发送 HTTP/1.1 请求，输出已验证的 TLS 信息与 HTTP 响应片段；正常完成或出错都会销毁 Socket。网络限制或证书失败会使 await 的操作报错。

```ts
import { connect } from "node:tls"

async function main() {
  // console is global. This example needs Internet access, not an npm package.
  const socket = connect({
    host: "example.com", port: 443,
    servername: "example.com", ALPNProtocols: ["http/1.1"],
  })
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", () => {
        console.log(socket.authorized, socket.getProtocol(), socket.getCipher())
        socket.write("GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n")
      })
      socket.on("data", data => console.log(data.toString()))
      socket.once("end", resolve)
      socket.once("error", reject)
      socket.setTimeout(10000, () => socket.destroy(new Error("Timed out")))
    })
  } finally {
    socket.destroy()
  }
}

void main()
```

连接自有服务时，使用它的 DNS 名称作为 `host` 和 `servername`，并填写实际端口、遵循对应应用协议。私有证书可按下文提供 CA，证书验证仍会执行。

## API 说明


`connect` 支持配置对象，以及 `(port, listener?)`、`(port, host, listener?)`、`(port, options, listener?)`、`(port, host, options, listener?)`。原生验证证书后才触发 `secureConnect`。需要 DNS SNI 时显式设置 `servername`；省略或空字符串不发送 SNI，证书仍按照 `host` 验证。

可在 `secureConnect` / `ready` 监听器中调用 `write()` 或 `end(data)`，支持 Uint8Array 子视图和在写回调中继续写入。HTTP 请求可使用 `write()` 配合 `Connection: close`，让服务器在响应后关闭连接。

默认 TLS 1.2–1.3，`minVersion`、`maxVersion` 只接受 `TLSv1.2` 或 `TLSv1.3`。对端证书链最多 64 KiB、16 张证书，超限在握手阶段拒绝。默认使用系统信任；`ca` 可用 ASCII PEM 字符串、Uint8Array 子视图或它们的数组替换系统信任锚，最多 16 张证书、合计 256 KiB。有效期、信任链和身份验证不可关闭。`ALPNProtocols` 最多 16 个 ASCII 名称，每项 1–255 字节。

`tls.rootCertificates` 返回冻结的数组，每项是 Scripting 随包提供的 Mozilla CA 快照中的一张 PEM 证书。默认连接使用平台信任库。

使用 `createSecureContext(options)` 在多个客户端连接或服务端之间复用信任锚、身份、协议版本和算法配置。客户端和服务端的身份都支持 PEM `cert`／`key`，或带可选 `passphrase` 的 PKCS#12 `pfx`。`ciphers` 接受冒号分隔的 TLS 1.2 表达式和 TLS 1.3 套件 `TLS_AES_128_GCM_SHA256`、`TLS_AES_256_GCM_SHA384`、`TLS_CHACHA20_POLY1305_SHA256`、`TLS_AES_128_CCM_SHA256`、`TLS_AES_128_CCM_8_SHA256`。列表中只有 TLS 1.3 套件时，连接只协商 TLS 1.3。`sigalgs` 和 `ecdhCurve` 接受底层支持的冒号分隔名称，例如 `rsa_pkcs1_sha256` 和 `X25519:P-256`。

设置 `checkServerIdentity(hostname, certificate)` 后，回调会在证书和主机名验证通过后收到对端证书链。返回 `Error` 拒绝连接，返回 `undefined` 继续。设置 `requestOCSP: true` 时，Socket 会在 `secureConnect` 前发出 `OCSPResponse` 事件。参数为对端附送的 OCSP 响应 Buffer，缺少响应时为 `null`。

继承 [TCP 客户端](../node_tcp/zh.md) 的流、队列、超时通知、取消、半关闭和脚本退出回收行为。连接遵循系统路由和当前 VPN。原生握手期限为 15 秒；握手前排队的数据不会以明文发送。每个上下文最多 32 个 TLS 句柄，数据队列遵循 TCP 流限制。

`encrypted`、`authorized`、`authorizationError`、`alpnProtocol`、`servername`、`getProtocol()` 和 `getCipher()` 提供握手信息。`getPeerCertificate()` 返回叶证书的原始 DER、SHA-256 指纹和证书中可用的通用名称。`getPeerCertificate(true)` 通过 `issuerCertificate` 返回对端发送的证书链。系统拒绝证书时会报 `ERR_TLS_CERT_VERIFY_FAILED` 并设置 `authorizationError`。已认证数据可能先交付，再报告后续传输错误。

完成认证后，`exportKeyingMaterial(length, label, context?)` 可为上层协议导出最多 64 KiB 的连接专用密钥材料，可选的 `context` 为不超过 16 KiB 的 Buffer。

`end()` 关闭 TLS 写方向并发送 `close_notify`，读取可持续至对端关闭 TLS 写方向。经过代理时，上游需保留 TCP 半关闭语义才能支持这种顺序。

## 监听和升级连接

`createServer(options, listener)` 返回支持 `listen()`、`address()` 和 `close()` 的服务端。监听器通过 `secureConnection` 收到 `TLSSocket`。握手错误通过 `tlsClientError` 报告。设置 `requestCert: true` 和 `ca` 可验证客户端。服务端请求客户端证书时，默认拒绝缺失或无效的证书。用 `handshakeTimeout` 设置服务端的握手期限，用 `honorCipherOrder: false` 在允许的套件中按客户端顺序选择。

用 `connect({ socket, servername, ca })` 将已有的二进制 Duplex 升级为 TLS，也可调用 `new TLSSocket(socket, options)` 并监听 `secure` 事件。自定义 Duplex 必须支持半关闭。使用 STARTTLS 时，先完成明文协议命令交换，移除原来的 `data` 或 `readable` 监听器，再交给 TLS。升级后的业务读写都使用新的 TLS 套接字。

## 会话与预共享密钥

保存 `session` 事件给出的 Buffer，下次连接同一对端并使用相同 TLS 配置时传入 `session`。`isSessionReused()` 表示对端是否接受恢复。Buffer 在当前 App 进程内有效。没有远端端口的自定义 Duplex 需要提供逻辑对端 `port` 才能使用会话恢复。会话无法使用时，连接会执行一次完整的认证握手。证书服务端用 `sessionTimeout` 设置秒级有效期，并可通过 `setTicketKeys()` 为后续连接更换 48 字节票据密钥。

TLS 1.2 和 TLS 1.3 的 PSK 认证使用同步 `pskCallback`。客户端回调在 TLS 1.2 中收到服务端提示，在 TLS 1.3 中收到 `null`，并返回 `{ identity, psk }` 或 `null`。服务端回调收到套接字和身份，返回密钥或 `null`。密钥使用字节视图。TLS 1.2 需要配置 PSK 套件，例如 `ECDHE-PSK-CHACHA20-POLY1305`。TLS 1.3 外部 PSK 使用 SHA-256 套件，例如 `TLS_AES_128_GCM_SHA256`。TLS 1.3 外部 PSK 握手即使未传入已保存会话，`isSessionReused()` 也可返回 `true`。

在已建立的 TLS 1.2 连接上调用 `socket.renegotiate(options, callback)` 可主动发起重协商。新握手完成后，套接字发出 `secure` 事件，回调收到 `null`。TLS 1.3 连接调用该方法会返回 `false`，回调收到错误。服务端可用 `requestCert` 和 `rejectUnauthorized` 配置新握手的客户端证书验证。

模块导入与支持范围总览：[Node API 兼容性](../node_compat/zh.md)。

## 处理访问错误

网络操作会在开始前检查访问权限，可能抛出或拒绝并返回 `error.code === "ERR_PRO_REQUIRED"`。连接或监听前应安装 socket/server 错误回调，并处理 Bonjour 的 Promise 拒绝。在 `finally` 中关闭 socket、停止 Bonjour 资源。访问权限到期后仍可清理。
