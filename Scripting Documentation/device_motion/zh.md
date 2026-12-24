全局 API `DeviceMotion` 在 iPhone 或 iPad 主 App 的前台脚本中读取本机融合运动数据，可获取设备姿态、旋转速率和去除重力后的加速度。

macOS 上，`getCapabilities()` 返回 `available: false`，频率上限为 0，参考系列表为空。`authorizationStatus` 和 `latest()` 均为 `null`。开始采样会以 `unavailable` 错误拒绝，停止采样无效果。下文的采样行为适用于 iOS 和 iPadOS。

## 检查能力并开始采样

`DeviceMotion.getCapabilities()` 返回 `available`、`maxRequestedHz` 和 `referenceFrames`。可请求的频率上限为 100 Hz。要测量实际频率，请比较连续样本的时间戳。

```ts
async function main() {
  const capabilities = DeviceMotion.getCapabilities()
  if (capabilities.available) {
    try {
      await DeviceMotion.startDeviceMotionUpdates({
        interval: 1 / 60,
        onUpdate(sample) {
          const { x, y, z } = sample.userAcceleration
          if (Math.hypot(x, y, z) > 0.7) console.log('检测到动作')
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

- `interval` 单位为秒，默认 `1 / 60`，须为有限数值且至少为 `0.01`。
- `referenceFrame` 默认使用 `xArbitraryZVertical`。如需校正航向或磁北参考系，请先在 `referenceFrames` 中检查 `xArbitraryCorrectedZVertical` 或 `xMagneticNorthZVertical`。
- 提交启动请求后 Promise 返回 `true`，样本由 `onUpdate` 接收。成功启动的新订阅会替换当前订阅。所属脚本退出或 App 进入后台时停止采样。
- `DeviceMotion.latest()` 返回当前脚本订阅的最后一个样本。首个样本到达之前及订阅结束后返回 `null`。

## 样本与授权

`DeviceMotionSample.timestamp` 是开机后秒数。`attitude` 包含四元数 `quaternion`（`x`、`y`、`z`、`w`）、`pitch`、`roll`、`yaw` 和 `referenceFrame`。角度单位为弧度，`rotationRate` 单位为弧度每秒，`userAcceleration` 和 `gravity` 单位为 g。可用时，`magneticField` 包含以微特斯拉为单位的 `field` 和校准精度 `accuracy`。

在 iOS、iPadOS 27.2 或更新版本上，`DeviceMotion.authorizationStatus` 返回 `notDetermined`、`denied`、`restricted` 或 `authorized`。在更早的系统上返回 `null`。Core Motion 会在需要时处理系统权限。

启动失败时可通过 `error.code` 读取 `invalidArgument`、`unavailable`、`unsupportedReferenceFrame` 或 `notAuthorized`。采样期间 Core Motion 的错误通过 `onError` 发送，并包含 `nativeDomain` 和 `nativeCode`。
