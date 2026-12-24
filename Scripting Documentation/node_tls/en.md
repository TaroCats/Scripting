# TLS sockets and servers (`tls` / `node:tls`)

## Imports and runnable example

Import `connect` from the built-in `node:tls` module (`tls` is equivalent); no npm installation or import from `scripting` is needed. Run the complete example in a full App script with Internet access. It connects to the real HTTPS service `example.com:443`, sends an HTTP/1.1 request after certificate verification, prints the verified TLS metadata and HTTP response chunks, and destroys the socket on completion or error. A network restriction or certificate failure rejects the awaited operation.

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

Use your service’s DNS name for both `host` and `servername`, its actual port, and its application protocol. For private certificates supply your CA as described below; certificate verification remains enabled.

## API reference


`connect` accepts an options object, `(port, listener?)`, `(port, host, listener?)`, `(port, options, listener?)`, or `(port, host, options, listener?)`. `secureConnect` fires after native certificate verification. Set `servername` explicitly for DNS SNI; without it no SNI is sent and certificates are checked against `host`. An empty string also disables SNI.

`write()` and `end(data)` also work inside `secureConnect` / `ready` listeners, including Uint8Array subviews and writes chained from completion callbacks. For HTTP, sending the request with `write()` and `Connection: close` lets the server close after its response.

TLS 1.2–1.3 is the default range; `minVersion` and `maxVersion` accept `TLSv1.2` or `TLSv1.3`. Peer certificate chains are limited to 64 KiB and 16 certificates; oversized chains reject during the handshake. System trust applies by default. `ca` replaces system anchors with ASCII PEM certificates: a string, Uint8Array view, or array of either, at most 16 certificates and 256 KiB total. Expiry, trust and identity checks remain mandatory. `ALPNProtocols` accepts up to 16 ASCII names, each 1–255 bytes.

`tls.rootCertificates` returns a frozen array of individual PEM certificates from the Mozilla CA snapshot shipped with Scripting. Default connections use the platform trust store.

`createSecureContext(options)` reuses trust anchors, identities, versions and algorithms across connections or servers. Client and server identities accept PEM `cert` and `key` or PKCS#12 `pfx` with an optional `passphrase`. The colon-delimited `ciphers` option accepts TLS 1.2 expressions and the TLS 1.3 suites `TLS_AES_128_GCM_SHA256`, `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_CCM_SHA256` and `TLS_AES_128_CCM_8_SHA256`. A list containing only TLS 1.3 suite names limits negotiation to TLS 1.3. `sigalgs` and `ecdhCurve` accept supported colon-separated names such as `rsa_pkcs1_sha256` and `X25519:P-256`.

An optional `checkServerIdentity(hostname, certificate)` receives the peer chain after certificate and hostname validation. Return an `Error` to reject or `undefined` to continue. With `requestOCSP: true`, the socket emits `OCSPResponse` before `secureConnect`, with the stapled response as a Buffer or `null` when the peer did not send one.

Calling `end()` closes the TLS write direction and sends `close_notify`; reads continue until the peer closes its TLS write direction. Any intervening proxy must preserve TCP half-close to support this sequence.

Sockets inherit [TCP client](../node_tcp/en.md) streams, queues, timeout notifications, cancellation, half-close and script-exit cleanup. Connections use system routing, including an active VPN. Native handshake timeout is 15 seconds. Writes queued before handshake never become plaintext. Each context supports at most 32 TLS handles; queued data remains subject to TCP stream limits.

`encrypted`, `authorized`, `authorizationError`, `alpnProtocol`, `servername`, `getProtocol()` and `getCipher()` describe the handshake. `getPeerCertificate()` returns the leaf certificate's raw DER, SHA-256 fingerprint and common name when available. `getPeerCertificate(true)` follows `issuerCertificate` through certificates presented by the peer. Native certificate rejection reports `ERR_TLS_CERT_VERIFY_FAILED` and sets `authorizationError`. An authenticated stream may deliver valid data before a later transport error.

On an authenticated socket, `exportKeyingMaterial(length, label, context?)` returns up to 64 KiB of connection-specific keying material for application protocols. The optional context is a Buffer of up to 16 KiB.

## Listening and upgrading a stream

`createServer(options, listener)` returns a server with `listen()`, `address()` and `close()`. The listener receives a `TLSSocket` on `secureConnection`. Handshake errors are reported through `tlsClientError`. Set `requestCert: true` and `ca` to authenticate clients. The server rejects missing or invalid client certificates by default when it requests them. `handshakeTimeout` controls the server-side handshake deadline, and `honorCipherOrder: false` follows the client's preference among allowed suites.

Pass a binary Duplex as `connect({ socket, servername, ca })` to upgrade an existing connection, or use `new TLSSocket(socket, options)` and listen for its `secure` event. A custom Duplex must support half-close. For STARTTLS, finish exchanging plaintext protocol commands and remove the previous `data` or `readable` listener before handing the stream to TLS. Continue application reads and writes on the TLS socket.

## Sessions and pre-shared keys

Save the Buffer emitted by `session` and pass it as `session` on a later connection with the same peer and TLS settings. `isSessionReused()` reports whether the peer accepted resumption. The Buffer is usable within the current App process. For a custom Duplex without a remote port, supply its logical peer `port` to use resumption. An unusable session leads to a full authenticated handshake. For certificate servers, `sessionTimeout` sets the lifetime in seconds and `setTicketKeys()` replaces the 48-byte ticket key for future connections.

Use a synchronous `pskCallback` for TLS 1.2 or TLS 1.3 PSK. A client callback receives the server hint for TLS 1.2 or `null` for TLS 1.3 and returns `{ identity, psk }` or `null`. A server callback receives the socket and identity and returns the key or `null`. Pass keys as byte views. For TLS 1.2, include a PSK cipher such as `ECDHE-PSK-CHACHA20-POLY1305`. For TLS 1.3 external PSK, use a SHA-256 suite such as `TLS_AES_128_GCM_SHA256`. A TLS 1.3 external PSK handshake can report `isSessionReused() === true` without a saved session.

Call `socket.renegotiate(options, callback)` to start an explicit renegotiation on an established TLS 1.2 connection. When a started exchange completes, the socket emits `secure` and the callback receives `null`. On a TLS 1.3 connection the call returns `false` and the callback receives an error. A server can set `requestCert` and `rejectUnauthorized` for the new handshake.

[Node modules and import guide](../node_compat/en.md).

## Handling access errors

Network operations check access before starting and may throw or reject with `error.code === "ERR_PRO_REQUIRED"`. Attach socket/server error handlers before connecting or listening, and handle Bonjour promise rejections. Close sockets and stop Bonjour resources in `finally`. Cleanup remains available after access expires.
