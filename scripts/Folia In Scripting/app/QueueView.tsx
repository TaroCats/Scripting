/** Native play-queue sheet: lists Folia's mirrored queue and lets the user play any row. */
import { Button, HStack, Image, List, NavigationStack, Text, VStack } from "scripting"
import type { QueueSnapshot } from "../shared/types"

export type QueueViewProps = {
  queue: QueueSnapshot | null
  onPlayIndex: (index: number) => void
  onDone: () => void
}

export function QueueView(props: QueueViewProps) {
  const tracks = props.queue?.tracks ?? []
  const currentId = props.queue?.currentId ?? ""

  return (
    <NavigationStack>
      <List
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: <Button title="关闭" action={props.onDone} />,
          principal: (
            <VStack spacing={2}>
              <Text font="headline" fontWeight="semibold">播放队列</Text>
              <Text font="caption2" foregroundStyle="secondaryLabel">{tracks.length} 首</Text>
            </VStack>
          ),
        }}
      >
        {tracks.length === 0 ? (
          <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }}>
            <Image systemName="music.note.list" foregroundStyle="secondaryLabel" />
            <Text font="footnote" foregroundStyle="secondaryLabel">
              队列尚未同步。请打开 Folia 并开始播放，队列会自动出现在这里。
            </Text>
          </HStack>
        ) : (
          tracks.map((item, index) => {
            const isCurrent = item.id === currentId
            return (
              <Button key={item.id + "#" + index} action={() => props.onPlayIndex(index)}>
                <HStack spacing={10}>
                  <Image
                    systemName={isCurrent ? "waveform" : "music.note"}
                    foregroundStyle={isCurrent ? "tintColor" : "secondaryLabel"}
                  />
                  <VStack alignment="leading" spacing={2}>
                    <Text
                      font="body"
                      fontWeight={isCurrent ? "semibold" : "regular"}
                      foregroundStyle={isCurrent ? "tintColor" : "label"}
                    >
                      {item.title || "未命名"}
                    </Text>
                    <Text font="caption" foregroundStyle="secondaryLabel">
                      {[item.artist, item.album].filter(Boolean).join(" — ") || "未知歌手"}
                    </Text>
                  </VStack>
                </HStack>
              </Button>
            )
          })
        )}
      </List>
    </NavigationStack>
  )
}
