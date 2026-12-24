# DeviceServices

On macOS, use `DeviceServices.connect` in the main app to open a TCP connection to an existing plist service. The connection provides `writePlist`, `readPlist` and `close`. macOS may request local network access when connecting to a nearby device.

`DeviceServices` is a global API on the main thread of App scripts. **Do not import it from `scripting` or a Node package.** It connects to an existing device-service endpoint and exchanges length-prefixed property lists. It does not perform pairing, establish TLS, sign packages, or install applications. Your script supplies the endpoint, session and service-specific commands.

## Connect and exchange property lists

This complete example expects a plist echo service at the host and port you supply:

```ts
async function main() {
  const connection = await DeviceServices.connect({
    host: "192.168.1.10", // Replace with your service endpoint.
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

`connect` uses plain TCP. Each message has a four-byte big-endian length followed by an XML or binary plist. `writePlist` defaults to binary. Plist values support strings, finite numbers, booleans, `Date`, `Uint8Array`, arrays, and string-keyed objects. Safe integers are returned as `number`; integers outside the JavaScript safe range are returned exactly as `bigint` (signed 64-bit and unsigned 64-bit values are supported). `writePlist` accepts `bigint` in the range −2^63 through 2^64−1. Unsafe `number` inputs, null, undefined, cyclic structures and functions are rejected. `readPlist` returns `null` for clean EOF before a new message; truncated or invalid messages reject and close the connection.

`maximumFrameBytes` defaults to 1 MiB and accepts 1024–8388608. Values are limited to 64 nesting levels and 16384 nodes. Deadlines are in milliseconds, default 30000, range 1–300000. An IO timeout or cancellation closes the connection; reconnect before retrying. Run one operation at a time per connection.

Use `String(value)` to display a large integer. Do not mix `bigint` and `number` in arithmetic, or pass a result containing `bigint` directly to `JSON.stringify`; convert intentionally, for example `JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value)`. Conversion to `number` can lose precision. Malformed incoming plist messages reject with `ERR_DEVICE_PROTOCOL` and close the connection; invalid outgoing values reject with `ERR_INVALID_ARG_VALUE`.

## Errors

Errors expose `code`, including `ERR_DEVICE_CLOSED`, `ERR_DEVICE_BUSY`, `ERR_DEVICE_PROTOCOL`, `ERR_DEVICE_TIMEOUT`, `ERR_DEVICE_CANCELLED`. Inspect the code instead of matching localized messages. `close()` remains available for cleanup.

