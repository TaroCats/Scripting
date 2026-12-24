FileManager 模块提供对文件系统的统一访问接口，是脚本与本地文件及 iCloud 文件交互的主要方式。它支持对目录与文件进行读取、写入、拷贝、移动、删除、压缩、解压、符号链接操作，以及 iCloud 文件管理等功能。

---

## macOS

在 Mac 主 App 中，`scriptsDirectory` 使用用户选择的本机、iCloud 或 WebDAV 脚本库。文件操作同时受脚本文件权限和 macOS App 沙盒约束。访问沙盒外的文件时请使用 `DocumentPicker` 授权，需要再次使用时可保存命名书签。四个 `safariBrowser…Directory` 属性跟随 Safari 扩展的数据存储设置。所选存储不可用时返回本机 App Group 中的目录。使用 `webDAVDocumentsDirectory` 前请先检查 `isWebDAVAvailable`。

Mac 小组件和控制中心小组件使用与主 App 相同的文件 API 和已保存的脚本权限。与主 App 共享文件时使用 `appGroupDocumentsDirectory`。扩展在渲染或执行操作时无法弹出授权，请先在 Mac 主 App 里授予所需的文件权限。

## 基本属性

### `FileManager.scriptsDirectory: string`

存放脚本文件的目录路径。开发者编写的脚本会存储在该目录中。

### `FileManager.isiCloudEnabled: boolean`

用于判断 iCloud 是否可用。若当前设备未登录 iCloud，或未授权 Scripting 使用 iCloud，该属性返回 `false`。

### `FileManager.iCloudDocumentsDirectory: string`

返回 iCloud 的 `Documents` 目录路径。若 iCloud 未启用，调用该属性会抛出错误。使用前应检查 `FileManager.isiCloudEnabled`。

### `FileManager.appGroupDocumentsDirectory: string`

返回 App Group 的共享 Documents 目录路径。存储于该目录的文件不会显示在系统的“文件”应用中，但 Widget 中运行的脚本可访问这些文件。

### `FileManager.isWebDAVAvailable: boolean`

用于判断 WebDAV 是否已经完成配置并可用。

### `FileManager.webDAVDocumentsDirectory: string`

返回 WebDAV 缓存下的 `Documents` 目录路径。写入到该目录的文件会在 WebDAV 配置可用后进入同步队列。

### `FileManager.safariBrowserDirectory: string`

返回 Safari 浏览器用户脚本的数据根目录。这个目录会跟随 Settings 中的 Safari Browser Data 存储位置，里面包含 `userscripts/`、`storages/` 和 `downloads/`。

当普通 app 脚本需要查看或维护整套 Safari 扩展数据时，可以使用这个目录。

### `FileManager.safariBrowserStorageDirectory: string`

返回 Safari 浏览器用户脚本的 GM value JSON 存储目录。它指向 `scripting-safari-extension/storages/`。

### `FileManager.safariBrowserDownloadsDirectory: string`

返回 Safari 浏览器用户脚本通过 `GM.download` 保存文件的目录。它指向 `scripting-safari-extension/downloads/`。

### `FileManager.safariBrowserUserscriptsDirectory: string`

返回从 Safari 扩展弹窗安装的用户脚本目录。它指向 `scripting-safari-extension/userscripts/`。

### `FileManager.documentsDirectory: string`

返回本地的 `Documents` 目录路径。存储于该目录的文件可在“文件”应用中查看，但 Widget 不可访问。

### `FileManager.temporaryDirectory: string`

返回临时目录路径，用于创建临时文件。系统可能在适当时机自动清除该目录内容。

---

## iCloud 文件管理

### `FileManager.isFileStoredIniCloud(filePath: string): boolean`

判断指定文件是否为存储于 iCloud 的文件。

| 参数     | 类型   | 说明     |
| -------- | ------ | -------- |
| filePath | string | 文件路径 |

### `FileManager.isiCloudFileDownloaded(filePath: string): boolean`

判断指定的 iCloud 文件是否已从云端下载到本地。

### `FileManager.downloadFileFromiCloud(filePath: string): Promise<boolean>`

下载指定的 iCloud 文件。

| 返回值             | 说明         |
| ------------------ | ------------ |
| Promise\<boolean\> | 下载是否成功 |

示例：

```ts
if (FileManager.isiCloudEnabled) {
  const file = FileManager.iCloudDocumentsDirectory + "/data.json";
  const ok = await FileManager.downloadFileFromiCloud(file);
}
```

### `FileManager.getShareUrlOfiCloudFile(path: string, expiration?: number): string`

生成 iCloud 文件的可分享下载链接。文件必须存在于 iCloud 且已上传。

| 参数       | 类型        | 说明                                                           |
| ---------- | ----------- | -------------------------------------------------------------- |
| path       | string      | 必须以 `FileManager.iCloudDocumentsDirectory` 为前缀的文件路径 |
| expiration | number 可选 | 链接过期时间戳                                                 |

使用时需配合 `try-catch` 捕获异常。

---

## 目录与文件操作

支持异步（Promise）与同步（Sync）两种版本。同步方法会阻塞执行线程，在性能敏感场景应优先使用异步版本。

### 创建目录

#### `createDirectory(path: string, recursive?: boolean): Promise<void>`

#### `createDirectorySync(path: string, recursive?: boolean): void`

| 参数      | 类型         | 说明                                |
| --------- | ------------ | ----------------------------------- |
| path      | string       | 目录路径                            |
| recursive | boolean 可选 | 若为 true，则自动创建不存在的父目录 |

### 创建符号链接

#### `createLink(path: string, target: string): Promise<void>`

#### `createLinkSync(path: string, target: string): void`

在 `path` 创建指向 `target` 的符号链接。

### 拷贝文件

#### `copyFile(path: string, newPath: string): Promise<void>`

#### `copyFileSync(path: string, newPath: string): void`

### 克隆文件

#### `cloneFile(source: string, destination: string): Promise<void>`

在同一卷上为普通文件创建写时复制（Copy-on-Write）副本。两个文件最初共享数据块，修改其中一个不会影响另一个。重写整个副本仍可能占用与完整拷贝相同的额外空间。

目标已存在（`EEXIST`）、路径跨卷（`EXDEV`）或文件系统不支持克隆（`ENOTSUP`）时，Promise 会被拒绝。此操作不会覆盖已有目标，也不会在克隆失败时改用完整拷贝。

```ts
const dir = FileManager.documentsDirectory
await FileManager.cloneFile(`${dir}/set.m4a`, `${dir}/set-edit.m4a`)
```

### 读取目录

#### `readDirectory(path: string, recursive?: boolean): Promise<string[]>`

#### `readDirectorySync(path: string, recursive?: boolean): string[]`

列出指定目录下所有内容，可递归。

### 判断文件存在性

#### `exists(path: string): Promise<boolean>`

#### `existsSync(path: string): boolean`

### 文件书签管理

文件书签用于持久访问用户授权的外部文件。

| 方法                    | 说明                                  |
| ----------------------- | ------------------------------------- |
| `bookmarkExists(name)`  | 判断书签是否存在                      |
| `getAllFileBookmarks()` | 获取所有书签名称与路径                |
| `bookmarkedPath(name)`  | 返回书签对应的路径，不存在时返回 null |

外部文件提供者离线、授权暂时不可用或启动恢复尚未完成时，`bookmarkedPath` 也返回 `null`；该调用不等待远程目录恢复。保存的书签不会因临时失败被删除，`bookmarkExists` 仍返回 `true`。`getAllFileBookmarks` 会保留这些名称，但不可用项的 `path` 是空字符串；使用路径前请检查非空。恢复网络后重新进入前台会后台重试，也可以在 Settings 的外部文件访问页面重新授权。

### 判断文件类型

| 方法                              | 返回    | 说明             |
| --------------------------------- | ------- | ---------------- |
| `isFile / isFileSync`             | boolean | 是否为文件       |
| `isDirectory / isDirectorySync`   | boolean | 是否为目录       |
| `isLink / isLinkSync`             | boolean | 是否为符号链接   |
| `isBinaryFile / isBinaryFileSync` | boolean | 是否为二进制文件 |

---

## 文件读写

支持三种读写格式：字符串、字节数组、Data。

### 读取文件

| 方法                | 返回类型   | 说明                 |
| ------------------- | ---------- | -------------------- |
| readAsString / Sync | string     | 指定编码读取文本内容 |
| readAsBytes / Sync  | Uint8Array | 读取为字节数组       |
| readAsData / Sync   | Data       | 读取为 Data 对象     |

### 写入文件

| 方法                 | 数据格式   |
| -------------------- | ---------- |
| writeAsString / Sync | string     |
| writeAsBytes / Sync  | Uint8Array |
| writeAsData / Sync   | Data       |

自动覆盖已有文件。

### 追加内容

| 方法              | 数据格式 |
| ----------------- | -------- |
| appendText / Sync | string   |
| appendData / Sync | Data     |

若文件或目录不存在将自动创建。

---

## 文件信息与操作

### `stat(path: string): Promise<FileStat>`

### `statSync(path: string): FileStat`

获取文件信息。若 path 为符号链接，会返回真实文件的状态。

### `rename / renameSync`

移动或重命名文件或目录。

### `remove / removeSync`

删除文件或目录（目录会递归删除）。

---

## 压缩与解压

### `zip(srcPath: string, destPath: string, shouldKeepParent?: boolean): Promise<void>`

### `zipSync(srcPath: string, destPath: string, shouldKeepParent?: boolean): void`

压缩文件或目录为 zip。

### `unzip(srcPath: string, destPath: string): Promise<void>`

### `unzipSync(srcPath: string, destPath: string): void`

解压 zip 文件。

示例：

```ts
const docs = FileManager.documentsDirectory;
await FileManager.zip(docs + "/MyScript", docs + "/MyScript.zip");
await FileManager.unzip(docs + "/MyScript.zip", docs + "/Output");
```

---

## 其他工具方法

### `mimeType(path: string): string`

返回文件的 MIME 类型。

### `destinationOfSymbolicLink(path: string): string`

返回符号链接指向的目标路径。

---

## 类型定义

### `FileStat`

```ts
type FileStat = {
  creationDate: number;
  modificationDate: number;
  type: string; // "file" | "directory" | "link" | "unixDomainSock" | "pipe" | "notFound"
  size: number;
};
```

分享面板与快捷指令自动取得的文件授权在“更多 → 外部文件访问 → 传入文件”中按来源管理，不会新增到命名书签列表。请通过 `Intent.filesParameter` 或对应输入参数读取这些文件；需要按名字长期引用时，请使用 DocumentPicker 保存命名书签。历史命名书签仍保持可见。Agent 挂载显示用户命名及关联工作区 ID，解除挂载请在所属工作区管理。清除不可用项只移除授权记录，不删除原文件；暂时离线的授权也可能不可用，清除后需要重新授权。

## 字节读取与 Data

`readAsBytesSync(path)` 返回 Uint8Array，与 readAsBytes(path) 一致。`readAsDataSync(path)` 和 readAsData(path) 返回原生 Data 包装。直接 JS 索引编辑可选 Uint8Array，原生 API 数据链可选 Data。

旧版本 readAsBytesSync 错误返回 ArrayBuffer；若脚本直接以该结果构造数值视图，应明确迁移：

```ts
const bytes = FileManager.readAsBytesSync('/path/to/weights.bin')
const exactBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
const weights = new Float32Array(exactBuffer)
```

文件长度须满足所选数值元素类型。任意 Uint8Array 子视图传给只收 ArrayBuffer 的 API 时，应如上保留 byteOffset/byteLength；单独使用 .buffer 可能包含无关字节。原始像素构图同时接收 Data 与字节数组，参见 [UIImage](scripting://doc?title=UIImage)。
