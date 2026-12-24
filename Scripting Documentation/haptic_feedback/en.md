`HapticFeedback` triggers tactile feedback on supported hardware. Use the example to try the available feedback patterns.

Mac Share scripts and notification content scripts expose the same system feedback methods.

On macOS, Scripting uses the system’s Force Touch feedback performer. All five impact methods use the same system impact pattern. `selection()` and `notificationSuccess()` use the alignment pattern. `notificationError()` and `notificationWarning()` use the level-change pattern. Feedback depends on the current device and system preferences. On Mac, `vibrate()` uses the same feedback as `mediumImpact()`.
