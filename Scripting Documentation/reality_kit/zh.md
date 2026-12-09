在主 App 前台脚本中创建和编辑三维场景。通过全局 `RealityKit` API 操作场景、实体和资源，从 `scripting` 导入 `RealityView` 显示场景。

原生 Mac 主 App 脚本在 macOS 14 及以上使用同一套非 AR 场景和渲染器。`RealityView` 嵌入原生桌面渲染视图，不会启动 ARSession、相机追踪、平面检测或相机画面；这些属于独立的 ARKit API。

| 原生 Mac 版本 | 可用范围，以 `getCapabilities()` 为准 |
| --- | --- |
| macOS 14+ | 场景、实体、静态网格、标准/自定义材质、纹理、透视渲染、挂载后处理、碰撞、基础动画、实体音频、AVPlayer 视频材质 |
| macOS 15+ | 原生组件信息/查询、动态网格、正交相机、ShaderGraph/材质程序、离屏渲染、粒子、低层纹理、网格/纹理计算、变形/IK、本地物理与关节、采样缓冲视频材质 |
| macOS 26+ | 网格实例化与实例计算、隐式动画、带状态/事件的 VideoPlayer 组件 |
| macOS 27+ | 可复用骨架、骨骼处理/重定向、动画图、变形栈、自定义变形器、根运动、外部纹理、实例属性 |

Mac 设置 `orbit: true` 后，可左键拖动旋转、右键拖动平移、滚轮或触控板捏合缩放。点击事件和拾取使用原生渲染视图坐标；脚本应保留已有相机按钮，供键盘和辅助功能操作。App 非活动或窗口隐藏、最小化、完全遮挡时会拆下渲染面，恢复可见和活动后重新挂载。脚本退出或显式释放时沿用原渲染器/资源清理。Mac 小组件、远程渲染 UI 和外接显示宿主不支持。

使用随系统或设备变化的功能前，先调用 `RealityKit.getCapabilities()`。动态网格、正交相机组件、表面查询和 ShaderGraph 材质需要 iOS 18 或 macOS 15 及以上版本。

动画图、可复用骨架、骨骼重定向和网格变形栈适用于 iOS 27 或 macOS 27 及以上版本。

通过[物理与碰撞](scripting://doc?title=RealityKit%20Physics%20and%20Collisions)添加刚体、触发器和胶囊角色。局部物理模拟需要 iOS 18 或 macOS 15 及以上版本。

通过[粒子发射器](scripting://doc?title=RealityKit%20Particle%20Emitters)设置爆发和播放状态来绘制效果。

使用[自定义 Metal 材质](scripting://doc?title=RealityKit%20Custom%20Metal%20Materials)控制表面着色和顶点位置。

通过[低层纹理](scripting://doc?title=RealityKit%20Low-Level%20Textures)更新和读回纹理区域。

通过 [Metal 纹理计算](scripting://doc?title=RealityKit%20Metal%20Texture%20Compute)在纹理上直接运行 GPU 内核。

通过[离屏渲染](scripting://doc?title=RealityKit%20Offscreen%20Rendering)获取场景像素并逐步推进动画。

通过[网格实例化](scripting://doc?title=RealityKit%20Mesh%20Instancing)绘制同一网格的多个实例。

通过[视频表面](scripting://doc?title=RealityKit%20Video%20Surfaces)在三维网格或按视频尺寸设置的屏幕上播放视频。

通过[空间音频](scripting://doc?title=RealityKit%20Spatial%20Audio)从场景实体播放声音。

```tsx
import { Button, Navigation, RealityView, Script, VStack } from "scripting"

const scene = RealityKit.Scene.create()
const mesh = RealityKit.Mesh.primitive({ type: "box", size: [1, 1, 1] })
const material = RealityKit.Material.create({ kind: "unlit", baseColor: [0.2, 0.7, 1, 1] })
const cube = RealityKit.Entity.create({ name: "Cube" })
cube.setModel(mesh, [material])
cube.setCollision({ shape: "box", size: [1, 1, 1] })
cube.setAccessibility({ label: "Cube" })
scene.add(cube)

const renderer = RealityKit.Renderer.create(scene, { orbit: true })

function Preview() {
  return (
    <VStack>
      <RealityView renderer={renderer} frame={{ height: 340 }} />
      <Button title="Reset camera" action={() => renderer.resetCamera()} />
      <Button title="Zoom in" action={() => renderer.zoom(1.2)} />
      <Button title="Zoom out" action={() => renderer.zoom(1 / 1.2)} />
    </VStack>
  )
}

try {
  await Navigation.present({ element: <Preview /> })
} finally {
  renderer.dispose()
  scene.dispose()
  cube.dispose()
  mesh.dispose()
  material.dispose()
  Script.exit()
}
```
