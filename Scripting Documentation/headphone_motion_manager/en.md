The `HeadphoneMotionManager` namespace streams motion data from headphones that support spatial audio with dynamic head tracking, such as **AirPods Pro**, **AirPods Max**, and **AirPods 3**.

Available on iPhone and iPad. On Mac, the app, native widgets, Share scripts, and notification content scripts expose this API. Check `isAvailable` before starting updates. The headset must support motion updates and the system must allow motion access.

It wraps Apple's `CMHeadphoneMotionManager` and exposes attitude, rotation rate, user acceleration, gravity, and connection events to your scripts.

---

## Properties

| Name | Type | Description |
| ---- | ---- | ----------- |
| `isAvailable` | `boolean` | Whether headphone motion data is currently available. Returns `false` on simulators or when no compatible headphones are reachable. |
| `isActive` | `boolean` | Whether Core Motion has activated updates. The first sample can still be pending. |
| `authorizationStatus` | `MotionAuthorizationStatus` | The system's `notDetermined`, `denied`, `restricted`, or `authorized` state for headphone motion. |
| `connectionStatus` | `'unknown' \| 'connected' \| 'disconnected'` | Last observed connection of the motion source. Automatic Ear Detection can cause a disconnect when you remove the earbuds. |
| `latest` | `HeadphoneDeviceMotion \| null` | Last sample from your script's current subscription. This can retain an older sample while the stream is interrupted. |
| `stats` | `{ hz: number \| null; lastSampleAt: number \| null }` | Observed rate over recent samples and last sample time in seconds since boot. `hz` is `null` until two samples arrive and during an interruption. |

---

## Methods

### `startDeviceMotionUpdates(options): Promise<boolean>`

Request motion updates. The promise resolves with `true` after submitting the request. `onUpdate` confirms a sample has arrived.

```ts
startDeviceMotionUpdates(options: {
  onUpdate: (motion: HeadphoneDeviceMotion) => void
  onError?: (error: Error & { code: string; nativeDomain?: string; nativeCode?: number }) => void
  onStateChange?: (state: HeadphoneMotionStreamState) => void
}): Promise<boolean>
```

| Option | Type | Required | Description |
| ------ | ---- | -------- | ----------- |
| onUpdate | `(motion: HeadphoneDeviceMotion) => void` | Yes | Called for every motion sample. |
| onError | `(error: Error & { code: string }) => void` | No | Called if Core Motion reports a streaming error. |
| onStateChange | `(state: HeadphoneMotionStreamState) => void` | No | Called when sample delivery starts, stops arriving, or resumes. |

A successful new start replaces the current subscription. Stopping also cancels pending starts.

`HeadphoneMotionStreamState` is `{ streaming: true }` while samples arrive. Its other form is `{ streaming: false, reason }`:

- `waitingForData` while waiting for the first sample after starting or reconnecting.
- `disconnected` after Core Motion reports a disconnect.
- `noData` after about three seconds without samples in the foreground. The sample gap alone does not identify its cause.
- `notAuthorized` when Core Motion reports denied or restricted access.

A new sample restores `streaming: true`. The system prompts for permission when needed. Known denial can reject startup with `error.code === 'notAuthorized'`; `unavailable` means Core Motion cannot currently provide headphone motion. If `noData` arrives while permission is undecided, check `authorizationStatus`.

### `stopDeviceMotionUpdates(): void`

Stop the current motion stream. Safe to call when no stream is active.

### `addListener(event, listener): void`

Subscribe to a connection event.

```ts
addListener(event: 'connect' | 'disconnect', listener: () => void): void
```

* `connect` fires when supported headphones become reachable.
* `disconnect` fires when they go away.

### `removeListener(event, listener): void`

Remove a previously registered listener. Pass the same function reference that was used with `addListener`.

---

## Data Types

```ts
type HeadphoneDeviceMotion = {
  timestamp: number          // seconds since device boot, monotonic
  attitude: {
    pitch: number            // radians
    roll: number             // radians
    yaw: number              // radians
    quaternion: { x: number; y: number; z: number; w: number }
  }
  rotationRate: { x: number; y: number; z: number }       // rad/s
  userAcceleration: { x: number; y: number; z: number }   // G
  gravity: { x: number; y: number; z: number }            // G
  sensorLocation: 'default' | 'leftHeadphone' | 'rightHeadphone'
  heading?: number                                        // degrees [0, 360)
  magneticField?: {
    field: { x: number; y: number; z: number }
    accuracy: 'uncalibrated' | 'low' | 'medium' | 'high'
  }
}
```

---

## Example

```ts
if (!HeadphoneMotionManager.isAvailable) {
  console.log("Headphone motion is not available on this device.")
} else {
  HeadphoneMotionManager.addListener('connect', () => {
    console.log("Headphones connected.")
  })
  HeadphoneMotionManager.addListener('disconnect', () => {
    console.log("Headphones disconnected.")
  })

  await HeadphoneMotionManager.startDeviceMotionUpdates({
    onUpdate: motion => {
      const yawDeg = motion.attitude.yaw * (180 / Math.PI)
      console.log(`yaw: ${yawDeg.toFixed(1)}°`)
    },
    onError: err => {
      console.error("motion error:", err.message)
    }
  })

  // Stop when finished:
  // HeadphoneMotionManager.stopDeviceMotionUpdates()
}
```

---

## Notes

* `Info.plist` must include `NSMotionUsageDescription`. Scripting already declares it.
