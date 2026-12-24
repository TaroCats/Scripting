# Screen Capture: Recording and Editor

Native Mac supports recording and recording preview on macOS 27 or later. The editor opens from the visible owning script window. Use destinations accessible to the script; choosing a path does not grant file access.

Use `createSession()`, then `addRecordingOutput({filePath, videoCodecType?, outputFileType?, mixesAudioWithMicrophone?, overwrite?})`, then `start()`. Attaching before start includes the first captured sample. One native recording may be attached at a time. Codec/container availability comes from `getRecordingCapabilities()`; defaults are H.264 (`avc1`) and MP4 (`public.mpeg-4`). File paths must be absolute, writable script-authorized locations. Existing files reject `fileExists` unless overwrite is explicitly true.

A recording exposes `state`, `recordedDuration` (seconds), `recordedFileSize` (bytes), `onStateChanged`, `finished` and `stop()`. Stopping the recording detaches and finalizes it while the session can continue. Stopping the session finalizes the attached recording. Await `finished` before previewing or sharing a file; attaching/starting does not prove the file is complete. A recording removed before capture begins rejects `aborted`. Native recording consumes the native stream and is independent of raw JS sample consumers.

Set `configuration.capturesAudio` for system audio on Mac, iPhone and iPad. On iPhone and iPad, `picker.showsMicrophoneControl` shows the narration option. The user's selection and separate microphone permission determine whether narration is available. `mixesAudioWithMicrophone` defaults to true. Set it to false to retain separate audio tracks. A busy incompatible shared audio session rejects `resourceBusy`. Applications using SharedAudioSession can configure compatible input beforehand.

`presentRecordingEditor(filePath)` opens the finished recording in the script's visible foreground interface. On Mac, use **Edit** to trim the video and save a separate `.mov` copy. On iPhone and iPad, the system recording editor opens. The promise resolves when the interaction ends and does not return a saved-file path. Keep the original completed recording result. Saving to Photos through another API needs its own permission.

The built-in **Screen Recording** script uses this workflow. On Mac, choose a screen or window in the system picker. Mac screen recordings can include system audio and do not request microphone access. On iPhone and iPad, choose full-display sharing. Stop recording before previewing the saved file.

## index.tsx

Run it inside the main App; the system picker requires user interaction. The Stop / Cancel button and closing the script release its session.

Open the documentation’s example entry to run the demo, or view the complete [index.tsx](index.tsx).
