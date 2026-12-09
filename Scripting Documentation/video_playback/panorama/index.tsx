import { Button, DragGesture, HStack, Navigation, NavigationStack, RealityView, Script, Text, VStack, useEffect, useRef, useState } from "scripting"

type ViewDirection = { yaw: number; pitch: number }

function camera({ yaw, pitch }: ViewDirection): RealityKit.Camera {
  const horizontal = yaw * Math.PI / 180
  const vertical = pitch * Math.PI / 180
  const length = Math.cos(vertical)
  return {
    position: [0, 0, 0],
    target: [Math.sin(horizontal) * length, Math.sin(vertical), -Math.cos(horizontal) * length],
    fieldOfView: 70,
  }
}

function Panorama({ player, renderer }: { player: VideoPlaybackController; renderer: RealityKit.Renderer }) {
  const direction = useRef<ViewDirection>({ yaw: 0, pitch: 0 })
  const dragOrigin = useRef<ViewDirection | null>(null)
  const [state, setState] = useState(player.state)
  const [error, setError] = useState("")
  useEffect(() => player.on("state", ({ state }) => setState(state)), [player])
  useEffect(() => player.on("error", ({ message }) => setError(message)), [player])

  function look(yaw: number, pitch: number) {
    direction.current = { yaw: ((yaw % 360) + 360) % 360, pitch: Math.max(-89, Math.min(89, pitch)) }
    renderer.setCamera(camera(direction.current))
  }

  async function play() {
    setError("")
    try {
      if (player.state === "ended") await player.seek(0)
      await player.play()
    } catch (error) { setError(String(error)) }
  }

  return <NavigationStack>
    <VStack spacing={12} padding navigationTitle="360° Video">
      <RealityView renderer={renderer} frame={{ minHeight: 160 }} accessibilityHidden gesture={DragGesture()
        .onChanged(({ startLocation, location }) => {
          dragOrigin.current ??= direction.current
          look(dragOrigin.current.yaw - (location.x - startLocation.x) * 0.3,
            dragOrigin.current.pitch + (location.y - startLocation.y) * 0.3)
        })
        .onEnded(() => { dragOrigin.current = null })} />
      <HStack spacing={12}>
        <Button title="Look left" action={() => look(direction.current.yaw - 30, direction.current.pitch)} />
        <Button title="Look right" action={() => look(direction.current.yaw + 30, direction.current.pitch)} />
        <Button title="Face forward" action={() => look(0, 0)} />
      </HStack>
      <HStack spacing={12}>
        <Button title="Look up" action={() => look(direction.current.yaw, direction.current.pitch + 25)} />
        <Button title="Look down" action={() => look(direction.current.yaw, direction.current.pitch - 25)} />
      </HStack>
      <HStack spacing={12}>
        <Button title="Play" disabled={state === "playing" || state === "buffering" || state === "failed"} action={() => void play()} />
        <Button title="Pause" disabled={state !== "playing" && state !== "buffering"} action={() => player.pause()} />
      </HStack>
      {error ? <Text>{error}</Text> : null}
    </VStack>
  </NavigationStack>
}

async function run() {
  const player = new VideoPlaybackController()
  let scene: RealityKit.Scene | undefined
  try {
    if (!RealityKit.getCapabilities().videoMaterial) throw new Error("Video materials are unavailable on this device.")
    const [source] = await DocumentPicker.pickFiles({ types: ["public.movie"], allowsMultipleSelection: false })
    if (!source) return
    const info = await player.open(source, { backend: "system" })
    const picture = info.tracks.find(track => track.kind === "video")
    if (!picture?.height || picture.width !== 2 * picture.height) {
      throw new Error("Choose a monoscopic equirectangular video with a 2:1 frame.")
    }
    scene = RealityKit.Scene.create()
    const sphere = RealityKit.Entity.create({ name: "Panorama" })
    sphere.setModel(RealityKit.Mesh.primitive({ type: "sphere", radius: 8 }), [
      RealityKit.Material.video(player, { faceCulling: "front" }),
    ])
    scene.add(sphere)
    const renderer = RealityKit.Renderer.create(scene, { camera: camera({ yaw: 0, pitch: 0 }) })
    await Navigation.present({ element: <Panorama player={player} renderer={renderer} /> })
  } catch (error) {
    await Dialog.alert({ title: "360° Video", message: String(error) })
  } finally {
    scene?.dispose()
    await player.dispose()
    Script.exit()
  }
}

void run()
