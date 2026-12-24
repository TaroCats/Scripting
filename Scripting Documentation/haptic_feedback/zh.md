`HapticFeedback` 在支持触觉反馈的硬件上提供触感。可以在示例中体验系统支持的反馈模式。

Mac 分享脚本和通知内容脚本提供同样的系统触感反馈方法。

在 macOS 上，Scripting 通过系统的 Force Touch 反馈机制执行。五种 `Impact` 方法使用同一种系统反馈。`selection()` 和 `notificationSuccess()` 使用对齐反馈，`notificationError()` 和 `notificationWarning()` 使用级别变化反馈。是否感到反馈取决于当前输入设备和系统设置。Mac 上的 `vibrate()` 使用与 `mediumImpact()` 相同的触感反馈。
