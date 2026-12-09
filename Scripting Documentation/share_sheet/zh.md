`ShareSheet.present(items)` 打开系统分享面板，可分享文字、URL、本地文件和 `UIImage`。分享成功时返回 `true`，关闭面板且未分享时返回 `false`。系统报告错误时拒绝 Promise。

在 Mac 上，分享面板从可见的脚本窗口或启动脚本的脚本库窗口打开。可用目的地由 macOS 和已安装的分享服务决定。脚本必须有权访问传入的本地文件。
