Scripting requires **per-script permission** by default. Turning off **Require Per-Script Permission** in Settings allows API calls with no saved decision. Saved Allow and Deny decisions still apply.

`Script.requestAccess` lets a script ask for access before it first calls an API. `pythonExecution` and `shellExecution` can be requested separately. `typeScriptExecution` is requested by Python’s `Script.runTS` or set in Settings → Script Permissions.

`Script.run` and `ScriptSession.call` share the saved decision for each caller → target pair. Allowing a launch lets a JavaScript target use its existing API grants and request undecided permissions. An API you already denied remains denied.

---

## `ScriptingApi`

Identifiers for the capabilities that can be granted per script:

```ts
type ScriptingApi =
  | "calendar"
  | "reminders"
  | "alarms"
  | "contacts"
  | "location"
  | "homeKit"
  | "photos"
  | "health"
  | "clipboard"
  | "fileSystem"
  | "sqlite" // macOS
  | "cRuntime"
  | "objcRuntime"
  | "pythonExecution"
  | "shellExecution"
  | "typeScriptExecution"
```

Use `cRuntime` to call script-declared C functions through `FFI`. Existing grants also allow scripts and their dependencies to call functions that access app files and hardware information. Declare it in the manifest or request it with `await Script.requestAccess(["cRuntime"])` before binding a function. Explicit approval is required even when the global per-script permission setting is off. This grant is independent of `objcRuntime`.

`objcRuntime` controls dynamic Objective-C calls. Before using `getClass`, explicit `.send()` or undeclared classes and members, obtain approval through the script manifest or check the result of `await Script.requestAccess(["objcRuntime"])`. Explicit approval is required even when Require Per-Script Permission is off. Ordinary calls to declared UI APIs do not need this permission. You can revoke access in Script Permissions.

On macOS, `sqlite` records a separate decision for each script, even when the global per-script permission setting is off. You can revoke it in Script Permissions. The Files permission and the directories available to the script still determine which database files it can access.

---

## `Script.requestAccess(apis: ScriptingApi[]): Promise<ScriptingApi[]>`

Requests per-script access to one or more capabilities and resolves with the capabilities that are granted.

- `apis` is required and must be a non-empty array. The promise rejects if it is empty or contains an unknown identifier.
- Prompts for the requested capabilities that have not been decided yet for this script, remembers the choices, and enforces them when the corresponding API is later used.
- Capabilities already allowed or denied are not asked again. If every requested capability is already decided, no prompt is shown.
- In environments without a presenting UI (Widget, Keyboard, Notification, or Share extensions), no prompt is shown.
- The permission sheet for device APIs lets the user set each capability individually or use **Allow All** / **Deny All**.
- API-specific access requirements are checked when the corresponding API is called.

```ts
const granted = await Script.requestAccess(["calendar", "reminders"])

if (granted.includes("calendar")) {
  // The Calendar API can now be used without a first-use prompt.
}
```

---

### macOS

A script launched from the Mac app uses the same per-script permission workflow. The request accepts permissions supported on Mac, including Files and SQLite. Declare the required permissions in the script manifest or await `Script.requestAccess` before using a synchronous API. You can review decisions in Settings → Script Permissions. Personal data access still requires the relevant macOS permission.

## Declaring required permissions

You can declare the capabilities a script needs by long-pressing the script and choosing **Required Permissions**. Declared capabilities are requested automatically the first time the script is run from the app.
