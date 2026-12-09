# 样本缓冲区播放

在 iOS/iPadOS 17 或 macOS 14 及以上的主 App 脚本中，使用统一时间线播放原生音视频样本。`AVSampleBufferDisplayLayer` 通过 `SampleBufferView` 显示视频，`AVSampleBufferAudioRenderer` 播放声音，`AVSampleBufferRenderSynchronizer` 协调两者的时间戳。

播放不需要相机或麦克风授权。文件访问沿用文档选择器和 AVAsset 的规则。在 iOS 和 iPadOS 上按需配置共享音频会话，避免停用其他功能正在使用的会话。macOS 同步器直接使用系统音频输出。`SampleBufferView` 可在 Mac 脚本窗口渲染。显示层绑定 RealityKit 目前适用于 iOS 和 iPadOS。

完整示例可选择本地视频或音频文件，从最早的源时间戳开始播放，提供暂停、继续和停止按钮，退出时释放读取器、样本、渲染器和时钟。可用编解码格式由系统决定。

## index.tsx

点击文档的示例入口即可运行，完整代码见同级 [index.tsx](index.tsx)。
