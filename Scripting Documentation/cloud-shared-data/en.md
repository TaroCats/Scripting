The `CloudSharedData` class lets your script read and write an iCloud-backed shared data store and collaborate on it with other users — for example a baby-growth log that the whole family maintains together through the same script.

Data is stored in CloudKit (the owner's private iCloud database) and synced across participants. It requires the user to be signed in to iCloud, and the script must declare the `cloudSharedData` permission.

The native Mac app uses the same iCloud-backed stores as iPhone and iPad. With the same iCloud account and CloudKit environment, reconnect using the same store UUID; each script still needs access on that installation. The script library's local/iCloud storage preference does not move or duplicate these CloudKit stores. Mac widget scripts can use a store after obtaining access in the main app.

---

## Choose a store

In the iPhone, iPad or native Mac app, call `CloudSharedData.presentStorePicker()` from a button such as **Connect shared data**. The user can choose a store they own, select a share they have accepted, or create a store. Confirming the selection grants the current script access to that store. The picker returns one store summary. Closing it before confirming returns `null`.

```ts
async function connectStore() {
  const selected = await CloudSharedData.presentStorePicker({
    prompt: "Choose where your family keeps its feeding log.",
    defaultName: "Family feeding log",
    currentStoreId: Storage.get<string>("feedingStoreId") ?? undefined,
  })
  if (selected == null) return null
  Storage.set("feedingStoreId", selected.id)
  return new CloudSharedData(selected.id)
}
```

`allowCreate` and `inviteAfterCreate` default to `true`. After creation, the system invitation sheet lets the user choose how to share. Closing that sheet still returns the new store. Set `inviteAfterCreate: false` to skip the invitation step, or `allowCreate: false` to limit the picker to existing stores. The script decides where to save the returned ID.

You can also use a UUID from **iCloud Shared Data** settings or an accepted invitation. The picker requires a foreground app window. On Mac, use the active and visible script window, or the script library window that started the run. A hidden script or a menu-bar run without a window cannot present the picker or an authorization prompt. In an iOS/iPadOS widget or another supported extension, use the ID saved by the script in the app.

Isolation works by consent, not structure:

* **Per script/skill** — the first time a given script or skill touches a store, the user is asked to grant access for that script + store. Denying makes all calls for that store fail. Grants can be revoked in Settings → iCloud Shared Data.
* **Across users** — handled by CloudKit and Apple ID. A user can only access a store that was explicitly shared with them and that they accepted.

---

## Creating an instance

```ts
// The UUID comes from Settings → iCloud Shared Data, or from a share you accepted.
const store = new CloudSharedData("3F2504E0-4F89-41D3-9A0C-0305E82C3301")
```

### Store information

Use `CloudSharedData.storeInfo(id)` to refresh an authorized store's summary, including in widgets. It returns `id`, `name`, `isOwner`, `permission`, and `participantCount`. `permission` is the current account's access. Enable editing when it is `"readWrite"`. It can be `null` when CloudKit cannot determine the permission. `participantCount` is the number of visible joined participants, including the owner. It is `1` for an unshared store and can be `null` when unavailable.

```ts
const storeId = Storage.get<string>("feedingStoreId")
const info = storeId == null ? null : await CloudSharedData.storeInfo(storeId)
const canEdit = info?.permission === "readWrite"
const showInvite = info?.isOwner === true
```

A deleted store or a share the account can no longer access returns `null` once the script is authorized. A request can reject on an authorization or iCloud failure. Grant access in the main app before reading the summary in an extension that cannot prompt.

### Check and request access

`store.accessStatus()` reads the effective script authorization locally without prompting. It returns `"granted"`, `"denied"`, or `"notDetermined"`. When permission prompts are disabled, an unset store is effectively granted. A recorded denial still applies. iCloud account and store availability are checked by requests that use the store.

Use `store.requestAccess()` after explaining why you need the store. It returns `true` when authorized and `false` when denied. Users can revisit an existing denial in **iCloud Shared Data → Script Access**. If a prompt is needed and the host cannot display it, the request rejects with `NO_UI_CONTEXT`.

### Handle errors

CloudSharedData errors have a readable `message` and a stable `code`. Branch on `PERMISSION_DENIED` or `ACCESS_NOT_DETERMINED` for script authorization, `CLOUD_PERMISSION_DENIED` for a CloudKit permission failure, and `NOT_OWNER` for owner-only actions. Other codes include `NO_UI_CONTEXT`, `ICLOUD_UNAVAILABLE`, `STORE_NOT_FOUND`, `NETWORK`, `INVALID_ARGUMENT`, `CHANGE_TOKEN_EXPIRED`, and `UNKNOWN`.

---

## Directory semantics (entries)

Use key/value entries when multiple people append or edit independent records — concurrent appends never conflict.

```ts
// Owner or any participant
await store.put("2026-06-20", { height: 75, weight: 9.2 })

const entry = await store.get("2026-06-20")
// entry?.value -> { height: 75, weight: 9.2 }

const all = await store.entries()
// [{ key: "2026-06-20", value: {...}, hasBlob: false }, ...]

await store.remove("2026-06-20")
```

Use `putMany()` for imports or updates to multiple independent keys. Results are in input order and report `saved`, `failed`, or `unknown`. A failed or unknown item includes a `code` and `message`. For an unknown result, check the stored entry before retrying. Invalid items and duplicate keys reject before the batch writes. Writes may be split across CloudKit operations.

Attach a binary blob to an entry:

```ts
const photo = Data.fromJPEG(image, 0.8)!
await store.put("first-smile", { note: "🙂" }, photo)
const e = await store.get("first-smile")
// e?.blob -> Data | null
```

Same key written again overwrites it (last write wins). Editing the *same* entry concurrently resolves last-writer-wins; appending or removing *different* keys never conflicts.

### Entry authors and timestamps

Both `get(key)` and `entries()` include these fields on each returned entry. The timestamps are JavaScript `Date` objects based on CloudKit server time.

| Field | Meaning |
| ----- | ------- |
| `createdAt` | When the entry was first saved. |
| `updatedAt` | When the entry was last saved. |
| `creatorUserRecordId` | The user record ID of the original author. |
| `lastModifiedUserRecordId` | The user record ID of the last person to save the entry. |
| `creatorDisplayName` | The original author's localized name, when visible in the current share. |

Unavailable fields are `null`. Older versions of Scripting may omit them. Use `??` for a fallback. The user record IDs can be compared within the same CloudKit container environment. `currentUserRecordId()` returns the signed-in user's ID in that environment.

```ts
const myId = await store.currentUserRecordId?.()
for (const entry of await store.entries()) {
  const isMine = myId != null && entry.creatorUserRecordId === myId
  console.log(isMine ? "Me" : entry.creatorDisplayName ?? "Family member")
}
```

These fields apply to the whole value at a key, including existing entries. If a daily entry contains several events, use one key per event to track each author's changes separately. Rewriting a key keeps its original author and creation time and updates the last modifier and update time. Deleting and recreating a key starts a new entry.

### Share participants

`participants()` returns the visible participants who have user record IDs. Each item includes `userRecordId`, `displayName`, `isCurrentUser`, and `isOwner`. `displayName` can be `null`. The visible list can vary by viewer. `shareInfo().participants` continues to provide a list of display names.

Use `resolveUser(id)` for a single lookup in the current share. A visible participant with an unavailable name returns `{ displayName: null }`. An ID the viewer cannot see, such as a former participant, returns `null`.

```ts
const entry = await store.get("2026-06-20")
const editorId = entry?.lastModifiedUserRecordId
if (editorId != null) {
  const editor = await store.resolveUser?.(editorId)
  console.log(editor?.displayName ?? "Family member")
}
```

To label many entries, call `participants()` once and match `userRecordId` to each entry's author or last modifier.

---

## Single-file semantics

When the whole store is one document, use the file APIs (independent of entries):

```ts
await store.writeFile(Data.fromString(JSON.stringify(state))!)
const data = await store.readFile()
```

Concurrent writes to the file are last-writer-wins.

---

## Sharing

```ts
// Obtain a link as the store owner:
const info = await store.share({ permission: "readWrite" })
// info.url -> send it via Messages, etc.

// Or present the native invite sheet (main app, Share / Translation UI extensions):
await store.presentShareSheet()

// Inspect participants / permission:
const current = await store.shareInfo()

// Stop sharing (owner only):
await store.stopSharing()
```

The invitation sheet reuses the existing share or creates a private share for the first invitation. The user can choose who has access and whether they can edit in the system sheet. `presentShareSheet()` still accepts the legacy `permission` option for compatibility. Mac uses the system iCloud sharing service in the active script window or the script library window that started the run.

`share()` returns a link without opening a sheet and can create a public share if needed. For an existing private share, only invited people can join with the returned link. A participant who accepted an invitation gets a `NOT_OWNER` rejection when calling it. Read `storeInfo(id).isOwner` to decide whether to show an invite action. `shareInfo().permission` describes the public link's access when enabled, while `storeInfo(id).permission` describes the current account.

The default `presentShareSheet()` resolves when the sheet is shown; on Mac, it resolves when the system sharing service starts. Use the dismissal option to receive its final result and update your UI after the user closes it.

```ts
const result = await store.presentShareSheet({ waitForDismissal: true })
console.log(result.status, result.shareInfo)
```

`unchanged` means the user closed the sheet without saving changes. `saved` confirms CloudKit saved the share, and `stopped` means sharing ended. An unresolved save failure rejects. `shareInfo` is the latest share information after dismissal, or `null` if the store is no longer shared.

---

## Staying in sync

```ts
// Pull-based: cheaply check whether anything changed, then re-read.
if (await store.refresh()) {
  const all = await store.entries()
}

// Best-effort signal: the store may have changed.
const unsubscribe = store.onChange(async () => {
  const all = await store.entries()
  // update your UI
})
// Call unsubscribe() when you no longer need updates.
```

`refresh()` uses an in-process cursor. For a cache that survives process restarts, use `changes()` with no token to build a snapshot. Apply each page using the stable `entryId` on entries and the values in `deletedEntryIds`. Save the token after applying the page, then pass it to `changes(token)`. Continue while `hasMore` is true. With a valid token and no changes, both lists are empty. Rebuild from a fresh snapshot on `CHANGE_TOKEN_EXPIRED`. Only reuse a token with its original store and iCloud account.

Use that same incremental pull when the app returns to the foreground or receives an `onChange()` signal. Delivery may be delayed, coalesced or missed. Call the unsubscribe function when finished.

On Mac, callbacks require the script to remain alive and the app to receive the CloudKit change signal. A quit app does not execute JS callbacks. Refresh after reopening or returning to the foreground; `onChange()` does not replace reading changes. Mac registrations are released automatically when their script ends.

Change pages include CloudKit dates and author IDs when available. Use `participants()` to look up display names for several entries at once.

## Host support

The table distinguishes the available paths from device testing. Store access requires iCloud and script authorization.

| Host | Read and write after authorization | First authorization | Store picker | Share sheet | Change signal |
| --- | --- | --- | --- | --- | --- |
| Foreground iPhone or iPad app | Verified on device | Prompt verified on device | Picker flow verified on iPad | Legacy sheet verified. Waiting for dismissal requires device verification | Observed in foreground |
| Foreground native Mac app | CloudKit verification pending | Native window prompt; verification pending | Native window picker; verification pending | System iCloud sharing service; verification pending | Host delivery and device verification pending; use incremental pull |
| Mac Widget | Available with prior grant. Device verification pending | Grant in the app | Requires the main app | Requires the main app | Pull changes when the timeline runs |
| iOS/iPadOS Widget | Available with prior grant. Device verification pending | Grant in the app | Rejected | No presentation context | Delivery unverified. Pull when your timeline runs |
| Keyboard, Notification, Intent | Device verification pending | Grant in the app for non-UI runs | Rejected outside the foreground app | Requires a presentation context. Device verification pending | Delivery unverified |
| Share and Translation UI extensions | Device verification pending | Requires a presentation context. Device verification pending | Rejected | Supported with a presentation context. Device verification pending | Delivery unverified |

---

## Methods

| Method | Description |
| ------ | ----------- |
| `CloudSharedData.presentStorePicker(options?)` | Choose or create a store in the foreground app. Returns a summary or `null` on cancellation. |
| `CloudSharedData.storeInfo(storeId)` | Read the summary of an authorized store, or `null` if it is gone. |
| `new CloudSharedData(storeId)` | Connect to a store by UUID (created in Settings, or shared with you). |
| `accessStatus()` / `requestAccess()` | Check local script access or request authorization. |
| `put(key, value, blob?)` | Write/overwrite an entry. |
| `putMany(items)` | Write a batch and return each item's outcome. |
| `get(key)` | Read an entry, or `null`. |
| `remove(key)` | Delete an entry. |
| `entries()` | List all entries with `hasBlob`. Use `get()` to retrieve an attachment. |
| `currentUserRecordId()` | Return the current iCloud user's record ID, or `null` when the account is unavailable. |
| `writeFile(data)` | Overwrite the store's single-file data. |
| `readFile()` | Read the single-file data, or `null`. |
| `refresh()` | Returns `true` if the store changed since the last call. |
| `changes(since?)` | Read a page of entry updates and deletions. |
| `onChange(callback)` | Observe remote changes; returns an unsubscribe function. |
| `share(options?)` | Start/fetch sharing; returns share info with a link. |
| `presentShareSheet(options?)` | Present the native invite sheet. Pass `waitForDismissal: true` to get the result after closing. |
| `shareInfo()` | Current share info, or `null`. |
| `participants()` | List visible participants with user record IDs, or `[]` if the store is missing or not shared. |
| `resolveUser(userRecordId)` | Look up a visible participant in the current share by user record ID. |
| `stopSharing()` | Stop sharing (owner only). |

---

## Notes

* Requires iCloud sign-in; declare the `cloudSharedData` permission in the script.
* Joining a shared store: open the share link in Scripting and tap Accept. The store then appears in the picker and in Tools → iCloud Shared Data.
* Always call the function returned by `onChange` when you are done observing.
