import { Image, Text, VStack, ZStack } from "scripting"

const dir = FileManager.appGroupDocumentsDirectory
const src = dir + "/folia-artwork-blur.jpg"

function Cell(props: { tag: string; children: any }) {
  return (
    <ZStack frame={{ width: 329, height: 155 }} clipped background="#222">
      {props.children}
      <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomLeading" }} padding={8}>
        <Text font="caption" foregroundStyle="white">{props.tag}</Text>
      </VStack>
    </ZStack>
  )
}

export default function Probe() {
  return (
    <VStack spacing={8} padding={8} background="#333">
      <Cell tag="C aspectRatio fill">
        <Image filePath={src} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} aspectRatio={{ contentMode: "fill" }} clipped />
      </Cell>
      <Cell tag="D resizable-ish">
        <Image filePath={src} frame={{ width: 329, height: 155 }} scaleToFill clipped />
      </Cell>
      <Cell tag="E aspectRatio 2.12">
        <Image filePath={src} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} aspectRatio={{ value: 329 / 155, contentMode: "fill" }} clipped />
      </Cell>
    </VStack>
  )
}
