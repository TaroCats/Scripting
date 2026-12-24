The global `DeviceMotion` API reads fused motion from the iPhone or iPad while your script runs in the foreground app. It provides orientation, rotation rate, and movement with gravity removed.

On macOS, `getCapabilities()` reports `available: false`, zero Hz and no reference frames. `authorizationStatus` and `latest()` are `null`. Starting updates rejects with code `unavailable`. Stopping updates has no effect. The sampling details below apply to iOS and iPadOS.

## Check availability and start

`DeviceMotion.getCapabilities()` returns `available`, `maxRequestedHz`, and `referenceFrames`. The request limit is 100 Hz. To measure the actual rate, compare successive sample timestamps.

```ts
async function main() {
  const capabilities = DeviceMotion.getCapabilities()
  if (capabilities.available) {
    try {
      await DeviceMotion.startDeviceMotionUpdates({
        interval: 1 / 60,
        onUpdate(sample) {
          const { x, y, z } = sample.userAcceleration
          if (Math.hypot(x, y, z) > 0.7) console.log('Movement detected')
        },
        onError(error) { console.log(error.code, error.message) },
      })
      await new Promise<void>(resolve => setTimeout(() => resolve(), 1000))
    } finally {
      DeviceMotion.stopDeviceMotionUpdates()
    }
  }
}

main().catch(error => console.log(error.message))
```

- `interval` is in seconds. It defaults to `1 / 60` and must be finite and at least `0.01`.
- `referenceFrame` defaults to `xArbitraryZVertical`. For a corrected heading or magnetic north, check `referenceFrames` for `xArbitraryCorrectedZVertical` or `xMagneticNorthZVertical` before starting.
- The promise resolves with `true` after submitting the request. `onUpdate` delivers the samples. A successful new start replaces the current subscription. The stream stops when the owning script exits or the app goes into the background.
- `DeviceMotion.latest()` returns the last sample received by your script's current subscription. It returns `null` until the first sample arrives and after the subscription ends.

## Samples and authorization

`DeviceMotionSample.timestamp` is in seconds since boot. `attitude` contains `quaternion` (`x`, `y`, `z`, `w`), `pitch`, `roll`, `yaw`, and `referenceFrame`. The angles are in radians, `rotationRate` is in radians per second, and `userAcceleration` and `gravity` are in g. `magneticField`, when available, contains `field` in microteslas and its calibration `accuracy`.

`DeviceMotion.authorizationStatus` returns `notDetermined`, `denied`, `restricted`, or `authorized` on iOS and iPadOS 27.2 or later. It returns `null` on earlier versions. Core Motion handles permission when needed.

Start failures can report `invalidArgument`, `unavailable`, `unsupportedReferenceFrame`, or `notAuthorized` in `error.code`. Errors reported by Core Motion during updates go to `onError` and carry `nativeDomain` and `nativeCode`.
