# 屏幕采集：录像与预览

原生 Mac 从 macOS 27 起支持录制和录像预览，编辑器从所属脚本的可见窗口打开。目标文件必须在脚本已有访问权限的范围内，传入路径不会授予文件访问权限。

顺序为 `createSession()` → `addRecordingOutput({filePath, videoCodecType?, outputFileType?, mixesAudioWithMicrophone?, overwrite?})` → `start()`。启动前挂载可包含最初样本；同一时刻只允许一个原生录像。`getRecordingCapabilities()` 返回设备支持的编码与容器；默认 H.264（`avc1`）和 MP4（`public.mpeg-4`）。路径必须是脚本获准访问的可写绝对路径；已有文件默认拒绝 `fileExists`，只有显式 overwrite=true 才覆盖。

录像提供 `state`、秒数 `recordedDuration`、字节数 `recordedFileSize`、`onStateChanged`、`finished` 和 `stop()`。停止录像只移除该录像并完成文件，会话仍可继续；停止会话会完成当前录像。预览或分享前等待 `finished`，挂载成功、启动成功不代表文件完整。采集启动前移除录像会拒绝 `aborted`。原生录像直接使用原生流，不依赖 JS 原始样本消费速度。

Mac、iPhone 和 iPad 均可用 `configuration.capturesAudio` 录制系统声音。在 iPhone 和 iPad 上，`picker.showsMicrophoneControl` 会显示讲解选项。用户选择及独立的麦克风权限决定是否启用讲解。`mixesAudioWithMicrophone` 默认 true，设为 false 可保留独立音轨。不兼容且正在使用的共享音频会话会返回 `resourceBusy`。使用 SharedAudioSession 的应用可预先配置兼容输入。

`presentRecordingEditor(filePath)` 在脚本的可见前台界面打开已完成的录像。在 Mac 上点击「编辑」可裁剪视频并另存为 `.mov` 副本。在 iPhone 和 iPad 上会打开系统录制编辑器。交互结束后 Promise 完成，不返回保存后的文件路径。请保留原始录像。另行保存到照片图库需要独立权限。

内置 **屏幕录制** 脚本使用相同流程。在 Mac 上，可在系统选择器中选择屏幕或窗口。Mac 录屏可包含系统声音，无需授予麦克风权限。在 iPhone 和 iPad 上，选择共享整个屏幕。停止录制后可预览已保存的文件。

## index.tsx

请在主 App 中运行示例。系统选择器需要用户操作；“Stop / Cancel”按钮和关闭脚本都会清理该脚本拥有的会话。

点击文档的示例入口即可运行，完整代码见同级 [index.tsx](index.tsx)。
