On iPhone and iPad, `BluetoothBackground` runs an installed script’s registered `bluetooth.tsx` handler for BLE Central events. An eligible event can wake Scripting or relaunch it after the system removes the app from memory.

On macOS, `getCapabilities()` reports `supported: false` and `restoration: "unsupported"`. `list()` returns an empty array and `get()` returns `null`. Registration, changes and background event handling fail explicitly. Foreground scripts can still use `BluetoothCentralManager` and `BluetoothPeripheralManager`.

## Registration

Create `bluetooth.tsx` using the editor's Add Bluetooth Background Script action. In `index.tsx`, explicitly register the target and any persistent notification subscriptions:

```tsx
const task = await BluetoothBackground.register({
  id: "sensor",
  target: {
    serviceUUIDs: ["180F"],
    localName: "My Sensor",
  },
  subscriptions: [{serviceUUID: "180F", characteristicUUID: "2A19"}],
})
console.log(task.state)
```

Registration requires the foreground main app, permission to access Bluetooth, and permission to run this task in the background. The script and exact npm dependencies must be available locally. The entry is always `bluetooth.tsx`; no `entry` option is accepted. Merely creating the file does not enable background work.

Registration completion means the task is saved. It does not mean a connection or device authentication succeeded. Changes to script sources or dependencies require foreground registration again. Background execution uses the registered package and does not compile or install dependencies.

## Event entry

```tsx
BluetoothBackground.handleEvents(async (event, context) => {
  if (event.type === "gap" || event.type === "disconnected") {
    // Discard incomplete protocol messages and reestablish application state.
    return
  }
  if (event.type !== "ready") return
  const state = await context.session.getState()
  console.log(state.peripheralId)
})
```

Register exactly one handler synchronously while loading the module. `connected` reports the BLE connection; `ready` also indicates that declared subscriptions are established. Each event has `id`, `taskId`, `revision`, `generation`, `sessionEpoch`, `sequence`, `timestamp` (Unix milliseconds), and `peripheralId`. Notification events include `characteristic` and `value` (`Data`). Errors include a machine-readable `code` and a message.

The session provides `getState()`, `readRSSI(options?)`, `readValue(characteristic, options?)`, `writeValue(characteristic, data, writeType, options?)`, `maxWriteValueLength(writeType)`, and `receiveValue(options)`. Characteristic descriptors contain both `serviceUUID` and `characteristicUUID`. Writes use `withResponse` or `withoutResponse`. `timeoutMs` ranges from 1 to 4000 and is also limited by the event's remaining execution budget. Reads of actively subscribed characteristics are rejected to avoid confusing notifications with read responses.

For request/response protocols, obtain `getState().lastSequence` before writing, then await `receiveValue({characteristic, afterSequence, timeoutMs})`. Notifications that arrive before the write completes are buffered. Use each received sequence as the next cursor. A cursor belongs to the current session epoch. Each characteristic allows one pending receiver; a notification delivered to a receiver is not delivered again as a separate event.

`context.checkpoint.read()` and `write(value)` save JSON state up to 64 KiB. Store secrets in Keychain. Do not store commands for automatic replay: a device may execute a command before the app saves its result.

## Recording RSSI with the phone locked

`readRSSI()` takes one reading in dBm while the task's peripheral is connected. It works in `connected` before service discovery finishes, or in `ready` after subscriptions are set up. The default timeout is 2 seconds. Each connection has one outstanding RSSI request. A timed-out request leaves the connection active, and further reads can return `OPERATION_PENDING` until its callback arrives or the link ends. Changes in signal strength alone do not trigger a script event.

The promise rejects with `SESSION_NOT_READY` if the peripheral is not connected, `DISCONNECTED` if it disconnects during the read, `TIMEOUT` if the deadline is reached, or `READ_FAILED` if Core Bluetooth reports an error.

Use this as the only handler in `bluetooth.tsx` for the test. It records events and takes one reading on each `ready`, with no writes to the peripheral.

```tsx
const key = "background-ble-rssi-test"

BluetoothBackground.handleEvents(async (event, context) => {
  const handledAt = Date.now()
  let rssi: number | undefined
  let sampleAt: number | undefined
  let error = event.error?.code
  if (event.type === "ready") {
    try {
      rssi = await context.session.readRSSI({ timeoutMs: 1000 })
      sampleAt = Date.now()
    } catch (cause) {
      error = (cause as { code?: string } | null)?.code ?? String(cause)
    }
  }
  const previous = Keychain.get(key)
  const entries = previous ? JSON.parse(previous) : []
  const entry = {
    taskId: event.taskId, type: event.type, eventAt: event.timestamp,
    handledAt, sessionEpoch: event.sessionEpoch, rssi, sampleAt, error,
  }
  const log = JSON.stringify([...entries, entry].slice(-50))
  if (!Keychain.set(key, log, { accessibility: "first_unlock_this_device" })) {
    throw new Error("Could not save the Bluetooth event log")
  }
})
```

Add `console.log(Keychain.get("background-ble-rssi-test"))` to the same project's `index.tsx` to view the log. Re-register in the foreground after editing the files. For an initial connection test, register with the peripheral out of range, lock the phone, and bring the peripheral into range. To test reconnecting, leave and return to range while locked. Compare `handledAt` and `sampleAt` with when you reopened the app. Use `sessionEpoch` to distinguish the readings across connections. Repeat with a manual force quit as a separate check.

While the app is suspended, eligible connection, disconnection, and characteristic notification events can wake it. After the system removes the app from memory, a matching event for a pending Bluetooth request can relaunch it and produce `restored`. If you swipe Scripting away in the app switcher, reopen it manually to resume background Bluetooth. Keeping the phone locked for a while does not establish whether iOS suspended the app. After restarting the phone, unlock it once before using this test. [Apple’s Bluetooth state restoration rules](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules)

## Task management

- `getCapabilities()` reports platform and authorization information and limitations.
- `list()` and `get(id)` inspect the calling script's tasks.
- `setEnabled(id, false)` stops a task; enabling again requires the foreground app and a valid registered package.
- `unregister(id)` removes the task registration and stops its requests.

More → Automation → Background Bluetooth provides native controls for inspecting, disabling, and unregistering tasks. Exiting `index.tsx` leaves explicitly registered tasks enabled. Renaming, deleting, or replacing a script invalidates its local registration; imported scripts do not inherit registrations or permission.

## Execution and restoration

The operating system schedules Bluetooth work. State Restoration restores native Bluetooth requests; the event entry rebuilds application state in a new JavaScript context. Global variables and timers do not provide persistent state. Keep event handlers short. The application uses a cooperative execution budget, which cannot preempt a synchronous JavaScript loop.

Background code cannot display UI, request new permissions, use audio keep-alive, or create legacy Bluetooth managers. When another existing script uses the same device, the new background task yields. Radio availability, pending requests, system policy, and user actions affect relaunch. Inspect `(await BluetoothBackground.getCapabilities()).limitations`; State Restoration does not guarantee continuous execution or relaunch in every situation.

Pure JavaScript dependencies may use the local module graph and supported compatibility modules such as `buffer`, `util`, and `stream`. Secure random bytes are available through `crypto.getRandomValues`. File, network, and VM modules (`fs`, `http`, `net`, `tls`, `vm`) are unavailable in the background entry; use the session and checkpoint APIs for its Bluetooth work and state. Timers belong only to the current short event execution.
