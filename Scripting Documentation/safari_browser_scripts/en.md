Safari Browser Scripts let Scripting run userscripts in Safari through the Safari Web Extension. The runtime supports Greasemonkey-style `GM.*` APIs and selected Scripting APIs.

---

## Where Scripts Run

There are two sources:

- `browser.tsx` in a Scripting script project. It is built to `browser.js`.
- Installed `.user.js` / `.js` files from Safari's extension popup.

Scripts installed from Safari's extension popup are stored under:

```ts
scripting-safari-extension/userscripts/
```

Downloads and GM storage live in the same root:

```ts
scripting-safari-extension/downloads/
scripting-safari-extension/storages/
```

This root follows the Safari Browser Data storage location configured in Settings, including WebDAV when enabled.

---

## Script Format

Create or install a `.user.js` / `.js` file with a userscript metadata block:

```js
// ==UserScript==
// @name GitHub Demo
// @match https://github.com/*
// @grant GM.log
// @grant Scripting.FileManager
// ==/UserScript==

GM.log("loaded", location.href)
```

Common metadata keys:

```ts
// @name
// @namespace
// @version
// @description
// @author
// @match
// @include
// @exclude
// @exclude-match
// @connect
// @grant
// @require
// @resource
// @run-at document-start | document-body | document-end | document-idle
// @inject-into auto | content | page
// @weight 1..999
// @noframes
// @homepageURL
// @supportURL
// @updateURL
// @downloadURL
// @license
```

`@weight` controls execution order when multiple scripts match the page. Larger weights run first. If no `@run-at` is provided, scripts run at `document-end`.

### Execution world and timing

- `@inject-into page` runs in Safari’s native MAIN world and shares the page’s `window`. It requires Safari 18.4 or later and access to the target website. You can modify the page’s `fetch` and `JSON.parse`. Page code can also interfere with your script. You can read `GM_info` and `GM.info`. Privileged extension APIs are unavailable.
- `@inject-into content` runs in an isolated world. Declare the `GM.*` or `Scripting.*` permissions you need with `@grant`.
- The default, `auto`, uses the isolated world for scripts requesting privileges. Scripts with no grants or `@grant none` try MAIN first. They fall back to the isolated world only when Safari has not started running the script. Explicit `page` scripts report injection failures.

MAIN injection does not create a DOM script element. The page’s CSP and Trusted Types rules still apply to the script’s own DOM writes, calls to `eval`, and similar operations. Dependencies loaded with `@require` share a function scope with the script body. Assign values to `window` to expose them to the page.

`document-start` schedules the script as early as possible. Loading the script and sending it to Safari take time, so the page’s first script may run earlier. Matching frames run independently. Add `@noframes` to run only in the top document.

If a script has no effect, check Safari website access, the script toggle, and the matching rules, then reload the page. Open the extension popup to check script status and runtime logs. The `MAIN scripting.executeScript` entry shows the result, any error, and whether the script fell back to the isolated world. Safari may show `anonymous` in a function stack. Use the script name in the log to identify it.

---

## Permissions

Privileged APIs must be declared with `@grant`.

```js
// @grant GM.getValue
// @grant GM.setValue
// @grant GM.xmlHttpRequest
// @grant GM.cookie
// @grant Scripting.FileManager
```

`@grant none` disables GM APIs, but `GM_info` and `GM.info` remain available for compatibility.

Cross-origin network, download, resource, and cookie access must be allowed with `@connect`.

```js
// @connect api.github.com
// @connect https://api.github.com/*
// @connect *
```

When a required grant or connect rule is missing, the runtime throws an error with a stable `code` such as `permissionDenied` or `connectDenied`.

---

## `GM_info`

`GM_info` and `GM.info` expose parsed metadata and runtime details:

```ts
GM_info.script.name
GM_info.script.version
GM_info.script.matches
GM_info.script.connects
GM_info.script.runAt
GM_info.script.injectInto
GM_info.script.weight
GM_info.scriptHandler
GM_info.version
```

---

## Supported GM APIs

### Storage

```ts
await GM.getValue(key, defaultValue)
await GM.setValue(key, value)
await GM.deleteValue(key)
await GM.listValues()

const id = GM.addValueChangeListener(key, (key, oldValue, newValue, remote) => {})
GM.removeValueChangeListener(id)
```

GM storage is stored as JSON under `scripting-safari-extension/storages/`.

### DOM and Menu

```ts
GM.log(...items)
GM.addStyle(css)
GM.addElement("div", { textContent: "Hello" })
GM.addElement(document.body, "button", { textContent: "Run" })

const id = GM.registerMenuCommand("Run", () => {})
GM.unregisterMenuCommand(id)
GM.removeMenuCommand(id)
```

Menu commands are shown in Safari's extension popup for the current page.

### Tabs, Clipboard, Notification

```ts
const tab = await GM.openInTab("https://github.com/trending", { active: false })
tab.close()
await GM.closeTab()

await GM.setClipboard("Hello")
await GM.notification({ title: "Scripting", text: "Done" })
```

`GM.closeTab()` closes the current tab when supported by Safari. `GM.openInTab()` returns a tab control with `close()`.

### Resources

```ts
const text = await GM.getResourceText("name")
const url = await GM.getResourceURL("name")
```

Declare resources in the metadata block:

```js
// @resource name https://example.com/file.txt
```

### Download

```ts
await GM.download({
  url: "https://example.com/file.txt",
  name: "file.txt",
  onload(response) {
    GM.log(response.path)
  }
})
```

Downloaded files are stored under `scripting-safari-extension/downloads/`.

### XHR

```ts
await GM.xmlHttpRequest({
  method: "GET",
  url: "https://api.github.com/zen",
  responseType: "text",
  overrideMimeType: "text/plain",
  onloadstart(event) {},
  onprogress(event) {},
  onreadystatechange(response) {},
  onload(response) {},
  onloadend(response) {}
})
```

The runtime supports `responseType` values `text`, `json`, `arraybuffer`, `blob`, and `document`, plus `user`, `password`, `headers`, `data`, `timeout`, `binary`, `overrideMimeType`, `upload` callbacks, `finalUrl`, and `responseURL`.

### Cookies

By default, `GM.cookie.list`, `set`, and `delete` use the Cookie store of the tab running the script, including its Safari profile or private-browsing session. An explicit `storeId` overrides this choice. If Safari cannot uniquely identify the originating tab's store, the operation reports an error rather than accessing the background's default store. Browser site permissions and `@connect` still apply. Cookie visibility also depends on domain, path, Secure and HttpOnly attributes; HttpOnly cookies are not visible through `document.cookie`.

```ts
await GM.cookie.set({
  url: location.href,
  name: "scripting_test",
  value: "1",
  path: "/",
  secure: true
})

const cookies = await GM.cookie.list({ url: location.href, name: "scripting_test" })
await GM.cookie.delete({ url: location.href, name: "scripting_test" })
```

Callback style is also supported:

```ts
GM.cookie.list({ url: location.href }, cookies => {
  GM.log(cookies)
})
```

---

## `Scripting.FileManager`

Use `@grant Scripting.FileManager` or `@grant Scripting.*` to access the API.

### Properties

```ts
Scripting.FileManager.documentsDirectory: string
Scripting.FileManager.iCloudDocumentsDirectory: string | null
Scripting.FileManager.appGroupDocumentsDirectory: string | null
Scripting.FileManager.safariBrowserDirectory: string
Scripting.FileManager.safariBrowserStorageDirectory: string
Scripting.FileManager.safariBrowserDownloadsDirectory: string
Scripting.FileManager.safariBrowserUserscriptsDirectory: string
Scripting.FileManager.isiCloudEnabled: boolean
```

In regular Scripting app scripts, the same Safari data directories are available as `FileManager.safariBrowserDirectory`, `FileManager.safariBrowserStorageDirectory`, `FileManager.safariBrowserDownloadsDirectory`, and `FileManager.safariBrowserUserscriptsDirectory`.

### Methods

```ts
await Scripting.FileManager.readAsString(path)
await Scripting.FileManager.writeAsString(path, contents)
await Scripting.FileManager.createDirectory(path, true)
await Scripting.FileManager.readDirectory(path)
await Scripting.FileManager.exists(path)
await Scripting.FileManager.remove(path)
```

All file operations are limited to directories exposed by `Scripting.FileManager`.

---

## `Scripting.tabs`

Use `@grant Scripting.tabs` (or `@grant Scripting.*`) to enumerate and switch the real open Safari tabs.

This is different from `GM.getTabs`, which is a per-script storage bus that only returns data your own script saved with `GM.saveTab` — it does not list real tabs or their URLs. `Scripting.tabs` returns the actual open tabs.

### Methods

```ts
const tabs = await Scripting.tabs.query()        // all open tabs
const current = await Scripting.tabs.getCurrent() // the tab this script runs in, or null
await Scripting.tabs.activate(tabs[0].id)         // switch focus to an already-open tab
```

Each tab is a `ScriptingTabInfo`:

```ts
interface ScriptingTabInfo {
  id: number | null
  url: string
  title: string
  active: boolean
  index: number
  windowId: number
  pinned: boolean
}
```

To open a new tab use `GM.openInTab(url)`; to close a tab use `GM.closeTab(id)` with an id from `query()`. `Scripting.tabs.activate()` only switches focus and never opens a new tab. On a single Safari window, `activate()` selects the tab; across separate windows it selects the tab within its own window.

> **Privacy:** A script granted `Scripting.tabs` can read the URL and title of **every** open tab, not just the page it runs in. Only grant it to scripts you trust. Userscripts require the Scripting extension to be allowed on the page, and must declare this grant explicitly.

---

## Installed Scripts

Safari's extension popup can install userscripts from the current page or from a URL. Installed scripts can be enabled, disabled, updated, or deleted in the popup and in More > Development > Safari Browser Scripts.

Use the More page to inspect:

- Installed userscripts.
- GM storage JSON files.
- Downloads created by `GM.download`.

---

## Example

```ts
// ==UserScript==
// @name Save Page URL
// @match https://github.com/*
// @grant GM.log
// @grant Scripting.FileManager
// ==/UserScript==

const fm = Scripting.FileManager
const dir = `${fm.appGroupDocumentsDirectory ?? fm.documentsDirectory}/Safari Notes`
const file = `${dir}/last-url.txt`

await fm.createDirectory(dir)
await fm.writeAsString(file, location.href)

GM.log(await fm.readAsString(file))
```


## No-UI translation (iOS/macOS 26+)

Declare `// @grant Scripting.Translation` and use `Scripting.Translation.translateInstalled({text, source, target?})` or `translateInstalledBatch({texts, source, target?})` in the content world. Requires installed languages; source is mandatory. Safari exposes only these two new no-UI methods, without download prompts or a translation host. A request accepts up to 64 texts and 256 KiB of UTF-8 text. See the [Translation documentation](../translation/en.md).


## Automatic installation detection

Script loading supports storage directory aliases. Files must remain within an allowed script-storage directory after symbolic links are resolved; links to files outside those directories are rejected. A `permissionDenied` response indicates a rejected path, while `assetFetchFailed` indicates that an allowed script file could not be read.

A `.js` link can point to a regular file with a different extension inside an allowed directory. Loading pins the opened file and rejects replacement symbolic links and non-regular files, including named pipes.

The current main document must be raw script text with a complete, correctly ordered userscript comment header at the beginning and a nonempty `@name` (including localized names). A BOM, whitespace and leading license comments are allowed. Embedded code in configurations, quoted examples and HTML code examples do not trigger installation. URLs ending in `.conf`, `.ini`, `.yaml`, `.yml`, `.json`, `.toml` or `.mobileconfig` are not redirected automatically.

The extension confirms the source document before redirecting; leaving or reloading it cancels older detection requests. Automatic redirection can be disabled, and going back from the installation page does not immediately redirect again. Manual installation by URL still supports raw script endpoints, but the fetched content must also have a valid leading metadata block.

Returning to the source or clicking the source link on the installation page keeps the script readable in the same tab, including after the extension background reloads. This protection ends when the tab navigates away from the source and its installation page, or closes. Done/Close closes the tab.
