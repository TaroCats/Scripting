# screenshotRef

把已渲染的视图捕获为 `UIImage`。给任意视图挂上 `screenshotRef`,之后在该 ref 上调用
`screenshot()` 即可按需对这个视图(含其子视图)截图。

这个修饰符需要已挂载的 iOS App 视图。原生 macOS 当前不开放这个同步修饰符。

## `screenshotRef?: RefObject<ScreenshotMaker>`

用 `useRef` 创建 ref 并传给你想捕获的视图。视图渲染后,`ref.current` 会被设为一个
`ScreenshotMaker`。

```ts
abstract class ScreenshotMaker {
  // 把所挂视图渲染成图片;视图尚未上屏时返回 null。
  screenshot(): UIImage | null
}
```

- `screenshot()` 返回 `UIImage`;当视图尚未完成布局 / 不在屏幕上时返回 `null`。
- 在动作里调用(如按钮点击),不要在渲染过程中调用——视图必须先存在。

## 示例

捕获一张卡片并保存到相册:

`Data`、`Photos` 和 `UIImage` 是全局 API，无需导入；UI 组件、hooks、`Script` 和 `ScreenshotMaker` 类型从 `"scripting"` 导入。

```tsx
import {
  Button,
  Image,
  Navigation,
  RoundedRectangle,
  Script,
  ScreenshotMaker,
  Text,
  useRef,
  useState,
  VStack,
} from "scripting"

function CaptureDemo() {
  const shotRef = useRef<ScreenshotMaker>(null)
  const [preview, setPreview] = useState<UIImage | null>(null)

  return (
    <VStack spacing={16} padding>
      {/* 要捕获的视图 */}
      <VStack
        screenshotRef={shotRef}
        spacing={8}
        padding
        background={
          <RoundedRectangle cornerRadius={16} fill="systemBlue" />
        }
      >
        <Text font="headline" foregroundStyle="white">Hello Scripting</Text>
        <Text font="subheadline" foregroundStyle="white">Snapshot me!</Text>
      </VStack>

      <Button
        title="Capture & Save"
        action={async () => {
          const image = shotRef.current?.screenshot()
          if (image == null) {
            console.log("view not ready")
            return
          }
          setPreview(image)

          const png = Data.fromPNG(image)
          if (png != null) {
            await Photos.savePhoto(png)
          }
        }}
      />

      {preview != null
        ? <Image image={preview} resizable scaleToFit frame={{ height: 160 }} />
        : null}
    </VStack>
  )
}

async function run() {
  await Navigation.present({ element: <CaptureDemo /> })
  Script.exit()
}

run()
```

## 原生捕获限制

截图使用已挂载的原生 App 视图及其显示缩放倍数，不会通过 `ImageRenderer` 重新渲染一份视图，也不是屏幕录制。iOS 截图使用标准动态范围，保留半透明像素的颜色。部分玻璃、shader、视频和嵌入式原生视图由系统另行合成，可能不会出现在视图快照中。返回 `null` 表示视图尚未就绪，或 UIKit 无法完成这次截图。请在目标系统上检查导出的实际像素。

## 说明

1. `screenshotRef` 可用于任意视图;捕获的图片覆盖该视图及其全部子视图。
2. ref 在视图渲染后才被填充;首次渲染前读取返回 `null`。
3. 编码结果用 `Data.fromPNG(image)` / `Data.fromJPEG(image, quality)`,再用 `Photos.savePhoto`
   保存,或用 `FileManager` 写入文件。
4. 用 `<Image image={...} />` 可直接显示捕获到的图片。
