`HeadphoneMotionManager` 命名空间用于从支持空间音频与动态头部追踪的耳机（如 **AirPods Pro**、**AirPods Max**、**AirPods 3**）读取运动数据。

iPhone 和 iPad 支持此 API。Mac 主 App、原生小组件、分享脚本和通知内容脚本均提供此 API。开始监听前请检查 `isAvailable`。耳机需支持动作数据，系统需允许访问。

它封装了 Apple 的 `CMHeadphoneMotionManager`，向脚本暴露姿态、旋转速率、用户加速度、重力以及连接/断开事件。

---

## 属性

| 名称 | 类型 | 说明 |
| ---- | ---- | ---- |
| `isAvailable` | `boolean` | 当前是否可用。模拟器或未连接到兼容耳机时返回 `false`。 |
| `isActive` | `boolean` | Core Motion 是否已激活更新。此时首个样本可能尚未到达。 |
| `authorizationStatus` | `MotionAuthorizationStatus` | 耳机运动的系统授权状态，取值为 `notDetermined`、`denied`、`restricted` 或 `authorized`。 |
| `connectionStatus` | `'unknown' \| 'connected' \| 'disconnected'` | 最近观测到的运动源连接状态。启用自动入耳检测时，取下耳机可能触发断开。 |
| `latest` | `HeadphoneDeviceMotion \| null` | 当前脚本订阅的最后一个样本。断流期间可能保留之前的样本。 |
| `stats` | `{ hz: number \| null; lastSampleAt: number \| null }` | 近期样本的实测频率和最后一个样本的开机后秒数。样本不足两帧或断流期间，`hz` 为 `null`。 |

---

## 方法

### `startDeviceMotionUpdates(options): Promise<boolean>`

请求运动更新。提交请求后 Promise 返回 `true`，通过 `onUpdate` 可确认样本已到达。

```ts
startDeviceMotionUpdates(options: {
  onUpdate: (motion: HeadphoneDeviceMotion) => void
  onError?: (error: Error & { code: string; nativeDomain?: string; nativeCode?: number }) => void
  onStateChange?: (state: HeadphoneMotionStreamState) => void
}): Promise<boolean>
```

| 参数 | 类型 | 是否必填 | 说明 |
| ---- | ---- | ---- | ---- |
| onUpdate | `(motion: HeadphoneDeviceMotion) => void` | 是 | 每条运动样本都会回调。 |
| onError | `(error: Error & { code: string }) => void` | 否 | Core Motion 报告流错误时回调。 |
| onStateChange | `(state: HeadphoneMotionStreamState) => void` | 否 | 开始收到样本、断流或恢复时回调。 |

成功启动的新订阅会替换当前订阅。停止时也会取消仍在等待的启动请求。

收到样本时，`HeadphoneMotionStreamState` 为 `{ streaming: true }`。其他状态为 `{ streaming: false, reason }`，其中原因有以下几种。

- `waitingForData` 表示启动或重连后正在等待首个样本。
- `disconnected` 表示 Core Motion 报告运动源断开。
- `noData` 表示前台约三秒未收到样本。只凭这段空窗无法判断原因。
- `notAuthorized` 表示 Core Motion 报告访问被拒绝或受限制。

收到新样本后恢复 `streaming: true`。系统会在需要时请求权限。已知权限被拒绝时，启动可能以 `error.code === 'notAuthorized'` 拒绝。`unavailable` 表示 Core Motion 当前无法提供耳机运动数据。若权限尚未决定且收到 `noData`，可查询 `authorizationStatus`。

### `stopDeviceMotionUpdates(): void`

停止当前的运动数据流。在没有活动流时调用是安全的。

### `addListener(event, listener): void`

订阅耳机连接事件。

```ts
addListener(event: 'connect' | 'disconnect', listener: () => void): void
```

* `connect`：检测到兼容耳机连接时触发。
* `disconnect`：耳机断开时触发。

### `removeListener(event, listener): void`

移除已注册的监听器。需要传入与 `addListener` 调用时相同的函数引用。

---

## 数据类型

```ts
type HeadphoneDeviceMotion = {
  timestamp: number          // 自设备启动以来的秒数，单调递增
  attitude: {
    pitch: number            // 弧度
    roll: number             // 弧度
    yaw: number              // 弧度
    quaternion: { x: number; y: number; z: number; w: number }
  }
  rotationRate: { x: number; y: number; z: number }       // 弧度/秒
  userAcceleration: { x: number; y: number; z: number }   // G
  gravity: { x: number; y: number; z: number }            // G
  sensorLocation: 'default' | 'leftHeadphone' | 'rightHeadphone'
  heading?: number                                        // 角度，范围 [0, 360)
  magneticField?: {
    field: { x: number; y: number; z: number }
    accuracy: 'uncalibrated' | 'low' | 'medium' | 'high'
  }
}
```

---

## 示例

```ts
if (!HeadphoneMotionManager.isAvailable) {
  console.log("当前设备不支持耳机运动数据。")
} else {
  HeadphoneMotionManager.addListener('connect', () => {
    console.log("耳机已连接。")
  })
  HeadphoneMotionManager.addListener('disconnect', () => {
    console.log("耳机已断开。")
  })

  await HeadphoneMotionManager.startDeviceMotionUpdates({
    onUpdate: motion => {
      const yawDeg = motion.attitude.yaw * (180 / Math.PI)
      console.log(`yaw: ${yawDeg.toFixed(1)}°`)
    },
    onError: err => {
      console.error("运动数据错误:", err.message)
    }
  })

  // 结束时调用：
  // HeadphoneMotionManager.stopDeviceMotionUpdates()
}
```

---

## 备注

* `Info.plist` 需声明 `NSMotionUsageDescription`，Scripting 已默认包含。
