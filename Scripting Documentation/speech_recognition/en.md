The `SpeechRecognition` interface provides a high-level API for performing speech recognition. It supports real-time speech recognition and recognition of audio files, offering flexibility in a variety of use cases.

The native Mac app supports file recognition and live transcription. Grant Speech Recognition access in System Settings. Live transcription also requires microphone access. By default it follows the Mac’s system input. Set `preferredInput: "builtInMic"` to use the built-in microphone for this recognition session when one is available. The system input setting stays in effect for other apps.

---

## Features Overview

- **Real-Time Recognition:** Transcribe live audio from the microphone.
- **File-Based Recognition:** Analyze and transcribe recorded audio files.
- **Multi-Language Support:** Specify the recognition locale for different languages.
- **Intermediate Results:** Access partial and final results for progressive transcription.
- **Custom Callbacks:** Handle transcription results and sound level changes with event listeners.

---

## Type Definitions

### `RecognitionTaskHint`
Hints for the type of task for which speech recognition is used:
- `'confirmation'`: For commands like "yes," "no," or "maybe."
- `'dictation'`: For tasks similar to keyboard dictation.
- `'search'`: For identifying search terms.
- `'unspecified'`: For general-purpose speech recognition.

---

### `SpeechRecognitionResult`
Represents the result of speech recognition:
- `isFinal`: Indicates if the transcription is complete and final.
- `text`: Convenience alias for `bestTranscription.formattedString`, kept for backward compatibility.
- `bestTranscription`: The transcription with the highest confidence level (`SpeechTranscription`).
- `transcriptions`: Alternative transcriptions of the audio, sorted in descending order of confidence (`SpeechTranscription[]`).
- `metadata`: Aggregate speech metrics. Only available on final results (iOS 14.5+) (`SpeechRecognitionMetadata`).

---

### `SpeechTranscription`
A transcription of recognized speech:
- `formattedString`: The entire transcription formatted into a single, user-displayable string.
- `segments`: The individual word/utterance segments that compose this transcription (`SpeechTranscriptionSegment[]`).

> Speaking rate and average pause duration are reported on `SpeechRecognitionResult.metadata` instead, and only on final results.

---

### `SpeechTranscriptionSegment`
A single segment within a transcription, typically corresponding to a word:
- `substring`: The text content of this segment.
- `substringRange`: The UTF-16 character range of `substring` within the parent transcription's `formattedString` (`{ location: number, length: number }`).
- `timestamp`: The seconds offset, relative to the audio start, at which this segment was spoken.
- `duration`: The duration in seconds of this segment within the audio.
- `confidence`: Confidence in the accuracy of this segment, in `[0.0, 1.0]`. Only meaningful on final results; partial results typically report `0`.
- `alternativeSubstrings`: Alternative substrings the recognizer also considered for this segment.

---

### `SpeechRecognitionMetadata`
Aggregate speech metrics for a final recognition result:
- `speakingRate`: Speaking rate in words per minute.
- `averagePauseDuration`: Average pause duration in seconds between words.
- `speechStartTimestamp`: Seconds offset within the audio at which the user started speaking.
- `speechDuration`: Duration in seconds of the spoken speech.

---

## Static Properties

### Supported Locales
- `supportedLocales`: Returns a list of locales supported by the speech recognizer, such as `"en-US"`, `"fr-FR"`, or `"zh-CN"`.

### Recognition State
- `isRecognizing`: Indicates whether a recognition request is currently active.

---

### Latest Microphone Recognition Error

`SpeechRecognition.lastError` is `null` when there is no error. When `start()` returns `false`, read its `code` and `message`. Recognition errors after startup also update it. System errors can include `operation`, `nativeDomain`, `nativeCode`, and `osStatus`. A new call to `start()` clears it.

## Methods

### Start Real-Time Recognition
`start(options: object): Promise<boolean>`  
Starts speech recognition from the device microphone. A return value of `true` means recognition started. Transcripts arrive separately through `onResult`.

#### Options
- `locale`: Locale string for the desired language (optional).
- Set `partialResults` to `true` to receive intermediate results. The default is `false`.
- `addsPunctuation`: Automatically add punctuation to results (default: `false`).
- Set `requestOnDeviceRecognition` to `true` to request on-device recognition where supported. The default is `false`.
- `taskHint`: Specify the recognition task type (`'confirmation'`, `'dictation'`, `'search'`, `'unspecified'`).
- `useDefaultAudioSessionSettings` defaults to `true`. Set it to `false` when the script has already configured and activated a recording session with a microphone input.
- `preferredInput`: Preferred audio input port. `'auto'` (default) lets the system choose;
  `'builtInMic'` forces the device's built-in microphone even when a Bluetooth headset is
  connected — useful for keeping wireless headphones for playback while recording from the
  built-in mic for better audio quality. Falls back silently to the system default when
  `builtInMic` is not available on the device.
- `onResult`: Callback for recognition results (`SpeechRecognitionResult`).
- `onSoundLevelChanged`: Callback for sound level changes (optional).

On-device support depends on the device and the selected locale. `supportedLocales` lists the locales available for speech recognition in general. Both recognition modes use the same microphone session setup. [Apple's on-device recognition requirements](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition)

#### Before using the microphone

1. Run microphone recognition in the Scripting app while it is in the foreground to grant microphone and speech recognition permissions. If access was previously denied, enable the permissions for Scripting in Settings.
2. Whenever possible, pause music, podcasts, and other playback before starting recognition and keep them paused while listening. This reduces sound picked up by the microphone and makes it easier for iOS to activate recording. If your script controls playback, pause or stop the player and wait for the playback code to deactivate the session it manages before calling `start()`.
3. For a widget, start recognition from an `AudioRecordingIntent` and keep its Live Activity active until recording cleanup is complete. [AppIntent](scripting://doc?title=AppIntent)

On iOS and iPadOS, when Scripting configures the default recording session it uses `playAndRecord` with `measurement` mode and preserves `mixWithOthers` if it was already enabled. If your script must play audio and recognize speech at the same time, configure `playAndRecord` with `mixWithOthers` before activating playback. In an `AudioRecordingIntent`, the default path reuses an active `playAndRecord` session with a microphone input and keeps its existing category, mode, and options.

When you pass `useDefaultAudioSessionSettings: false`, verify that `SharedAudioSession.currentRoute.inputs` has a microphone after configuring and activating the session. The script is responsible for releasing the session it activated. [SharedAudioSession](scripting://doc?title=SharedAudioSession)

#### Example
```ts
const started = await SpeechRecognition.start({
  locale: "en-US",
  partialResults: true,
  addsPunctuation: true,
  onResult: (result) => {
    console.log("Transcription:", result.text)
  },
  onSoundLevelChanged: (level) => {
    console.log("Sound Level:", level)
  }
})
if (!started) {
  console.log("Could not start speech recognition", SpeechRecognition.lastError)
}
```

#### Troubleshoot startup failures

When `start()` returns `false`, read `lastError` before retrying. Its `code` can help identify the next step.

| Code | What to check |
| --- | --- |
| `microphonePermissionDenied` or `speechPermissionDenied` | Grant the corresponding permission in the foreground first. |
| `audioInputUnavailable` | Check the active microphone route in `SharedAudioSession.currentRoute.inputs` and check that the selected microphone is connected and available. |
| `cannotRecordInBackground` | Check that the intent has started its Live Activity and that playback has released its session. iOS can reject a switch from active playback to recording in the background with OSStatus `560557684` (`!int`). |

If startup succeeds and no text arrives, check `lastError` again for a recognition error. Set `partialResults: true` if you want text before the final result, and check `result.isFinal` when you need a completed transcription.

For failures on iOS and iPadOS, log `lastError` together with the session's `category`, `mode`, `categoryOptions`, and `currentRoute` before and after the start attempt.

---

### Recognize Speech in Audio Files
`recognizeFile(options: object): Promise<boolean>`  
Starts recognition for a recorded audio file.

#### Options
- `filePath`: Path to the audio file.
- `locale`: Locale string for the desired language (optional).
- `partialResults`: Return intermediate results (default: `false`).
- `addsPunctuation`: Automatically add punctuation to results (default: `false`).
- Set `requestOnDeviceRecognition` to `true` to request on-device recognition where supported. The default is `false`.
- `taskHint`: Specify the recognition task type (`'confirmation'`, `'dictation'`, `'search'`, `'unspecified'`).
- `onResult`: Callback for recognition results (`SpeechRecognitionResult`).

#### Example
```ts
await SpeechRecognition.recognizeFile({
  filePath: FileManager.join(FileManager.documentDirectory, "example.wav"),
  locale: "en-US",
  addsPunctuation: true,
  onResult: (result) => {
    console.log("File Transcription:", result.text)
  }
})
```

---

### Stop Recognition
`stop(): Promise<void>`  
Stops an active speech recognition session. If you stop before receiving a final result, save the latest partial result if you need it. A manual stop may end recognition without a final callback.

On iOS and iPadOS, recognition restores the default audio session settings it changed and still manages, and can deactivate a session that it activated for recognition. If recognition reused an existing session or you passed `useDefaultAudioSessionSettings: false`, the code that activated the session remains responsible for releasing it.

#### Example
```ts
await SpeechRecognition.stop()
```

---

## Examples

### Real-Time Recognition with Progress Updates
```ts
await SpeechRecognition.start({
  locale: "en-US",
  onResult: (result) => {
    console.log(result.isFinal ? "Final Result:" : "Partial Result:", result.text)
  },
  onSoundLevelChanged: (level) => {
    console.log("Sound Level:", level)
  }
})
```

### Recognize Audio File
```ts
await SpeechRecognition.recognizeFile({
  filePath: FileManager.join(FileManager.documentDirectory, "audio.m4a"),
  partialResults: false,
  onResult: (result) => {
    console.log("File recognition completed. Transcription:", result.text)
  }
})
```

### Inspect Word-Level Timing and Alternatives
```ts
await SpeechRecognition.recognizeFile({
  filePath: FileManager.join(FileManager.documentDirectory, "audio.m4a"),
  partialResults: false,
  onResult: (result) => {
    if (!result.isFinal) return

    for (const segment of result.bestTranscription.segments) {
      console.log(
        `[${segment.timestamp.toFixed(2)}s + ${segment.duration.toFixed(2)}s] `
          + `${segment.substring} (confidence ${segment.confidence.toFixed(2)})`
      )
      if (segment.alternativeSubstrings.length > 0) {
        console.log("  alternatives:", segment.alternativeSubstrings.join(", "))
      }
    }

    if (result.metadata) {
      console.log("Speaking rate (wpm):", result.metadata.speakingRate)
      console.log("Speech duration (s):", result.metadata.speechDuration)
    }

    if (result.transcriptions.length > 1) {
      console.log("Alternative transcriptions:")
      for (const t of result.transcriptions.slice(1)) {
        console.log(" -", t.formattedString)
      }
    }
  }
})
```

---

### Stop Active Recognition
```ts
if (await SpeechRecognition.start({
  // ...
})) {
  // Stop after 10 seconds.
  setTimeout(() => {
    await SpeechRecognition.stop()
  }, 10 * 1000)
}

```

---

## Notes

- Ensure the necessary microphone or file access permissions are granted before using this API.
- Use `supportedLocales` to determine available languages for recognition.
- For optimal performance, use audio files in formats supported by iOS (e.g., `.wav`, `.m4a`).
