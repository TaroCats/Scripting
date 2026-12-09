import { HStack, Image, Navigation, Script, Text, VStack } from "scripting"

async function run() {
  const source = UIImage.fromRGBA(2, 1, new Uint8Array([
    255, 0, 0, 255,
    255, 0, 0, 0,
  ]))
  const tinted = source?.withTintColor("#007AFF", "alwaysOriginal")
  const template = tinted?.withRenderingMode("alwaysTemplate")
  if (!source || !tinted || !template) {
    throw new Error("Failed to prepare the sample images.")
  }

  await Navigation.present({
    element: <VStack spacing={16} padding={20}>
      <HStack alignment="firstTextBaseline" spacing={16}>
        <Image image={source} resizable frame={{ width: 80, height: 32 }} />
        <Image image={tinted} resizable frame={{ width: 80, height: 32 }} />
        <Image image={template.withBaselineOffset(8)} resizable
          foregroundStyle="#FF9500" frame={{ width: 80, height: 32 }} />
      </HStack>
      <Text>{`Original pixel: ${source.pixelColor(0, 0)?.hex}`}</Text>
      <Text>{`Tinted pixel: ${tinted.pixelColor(0, 0)?.hex}`}</Text>
      <Text>{`Transparent pixel alpha: ${tinted.pixelColor(1, 0)?.alpha}`}</Text>
      <Text>{`Rendering modes: ${source.renderingMode}, ${tinted.renderingMode}, ${template.renderingMode}`}</Text>
    </VStack>,
  })
}

run().finally(() => Script.exit())
