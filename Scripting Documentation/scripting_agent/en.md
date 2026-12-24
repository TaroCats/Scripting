# ScriptingAgent

Use the global `ScriptingAgent` without an import in an installed script's `index.tsx`. On Mac, start the script from the script library or a foreground script window. Authorization and confirmation use the window hosting the run, and chats open in the app's Agent workspace. Press Escape to close an authorization prompt without saving a permission choice. On iPhone and iPad, `home_screen_default_ui.tsx`, `keyboard.tsx`, and `intent.tsx` also expose the same methods. Check `typeof ScriptingAgent !== "undefined"` before checking for the method you need. All methods return promises. Errors expose a stable `code` and a localized `message`.

Home screen calls use the window hosting that script. Intent operations that need a page or confirmation can ask the system to continue in Scripting. Grant background calls their permissions in advance.

Keyboard scripts require Full Access. `openNewChat` and `openSession` save a native handoff, return an accepted `sessionId`, and open Scripting to show the chat. This return confirms the handoff; the App still checks the request before displaying or sending it. Requests expire after two minutes. A changed installation, permission, workspace, model connection, account, or selected skill can prevent acceptance. Run the keyboard script again if the App cannot open the request. Other keyboard methods run inside the keyboard while it stays active; closing the keyboard cancels unfinished work. `run` uses the tools available in the keyboard process and saves submitted progress if interrupted.

| Method | What it does |
| --- | --- |
| `listProviders()` | Lists the IDs, names, and model information of configured providers. |
| `setProvider(request)` | Confirms a create or update for a custom provider and its optional middleware order. Returns its public summary, or `null` if cancelled. |
| `getProviderMiddleware(providerId)` | Reads the middleware order, eligible scripts, and revision for a saved provider connection. |
| `setProviderMiddleware(providerId, { revision, scriptNames })` | Confirms a replacement middleware order for a saved connection. Returns its new state, or `null` if cancelled. |
| `listWorkspaces()` | Lists managed Agent workspaces. The default workspace has ID `default`. |
| `createWorkspace(options?)` | Opens a form with optional `name`, `icon`, and `color`. Returns the saved workspace, or `null` if cancelled. |
| `listSkills({ workspaceId?, includeDisabled? })` | Lists available skill IDs. Pass `includeDisabled: true` to include installed skills disabled in that workspace. |
| `getSkill(id)` | Gets the display name, description, Markdown instructions, and current revision of a user-managed skill. |
| `createSkill({ name, description, instructions })` | Creates a user-managed Markdown skill in the shared skill library. |
| `updateSkill(id, { revision, changes })` | Updates the supplied skill fields. Read the skill again if you receive `conflict`. |
| `deleteSkill(id)` | Shows a confirmation for each deletion. Returns `true` when removed, or `false` when cancelled. |
| `openNewChat(options?)` | Opens a new Agent chat and returns `{ sessionId }`. Pass `autoSend: true` to send the initial message as soon as the chat opens. |
| `run(options)` | Starts a new Agent chat in the background and returns `{ sessionId, text }` when it has a text reply. |
| `listSessions({ workspaceId?, limit?, cursor? })` | Lists saved general Agent chats from newest to oldest. Pass `nextCursor` to fetch another page. |
| `openSession(id)` | Shows that Agent chat and returns `{ sessionId }`. |

Declare `scriptingAgent` in your script's permissions for provider and workspace operations, the skill list, and new chats. History uses `scriptingAgentHistory`. Conversation titles can include an excerpt from an initial message. Reading or changing a skill's instructions uses `scriptingAgentSkills`. The user can review these grants in the app's script permissions settings.

For `setProvider`, use `{ operation: "create", config }` or `{ operation: "update", providerId, changes }`. A configuration includes `name`, `baseURL`, `apiType`, `auth`, and `models`. Model entries have an `id` and `contextWindow`, plus optional limits and capabilities. Set `defaultModelId` to choose which model opens by default for the provider. Supplying a new `models` list replaces the old list. When changing the endpoint or API type, supply the new `auth` explicitly. Use `{ type: "apiKey", apiKey }` with an HTTPS endpoint, or `{ type: "none" }` for an endpoint without a key. Fetch private keys from your script's private credential storage. Provider summaries only expose public fields.

Call `openNewChat` with a workspace ID and the provider and model IDs from `listProviders`. Pick a model with `chatSelectable: true`. Omit `model` to use the Agent default. Omit `skillIds` to use the workspace's choices, or pass an empty array to start a chat without listing optional skills for the Agent. Skill selection works within the workspace's existing grants.

Put calls that use `await` inside an `async` function in `index.tsx`. This example opens a draft from a button in the script's window.

```tsx
import { Button, Navigation, Script } from "scripting"

async function openDraft() {
  const [provider] = await ScriptingAgent.listProviders()
  const model = provider?.models.find(model => model.chatSelectable)
  if (provider && model) {
    await ScriptingAgent.openNewChat({
      workspaceId: "default",
      model: { providerId: provider.id, modelId: model.id },
      initialMessage: { text: "Help me organize these notes." }
    })
  }
}

async function main() {
  await Navigation.present(<Button title="Open Agent draft" action={openDraft} />)
  Script.exit()
}

main()
```

The draft can also contain `{ type: "image", image }` with a `UIImage` or `{ type: "file", path }` with an absolute local file path your script can read. The user can review and edit the draft before sending. A new draft appears in history after the Agent saves the conversation.

## Manage provider middleware

Pass `middleware: { scriptNames }` alongside `config` when creating a provider. When updating, pass `middleware: { revision, scriptNames }` alongside `changes`. Omitting `middleware` starts a new provider with an empty list or preserves the existing list on update. An empty `scriptNames` clears the list. The provider and middleware changes are confirmed together.

```ts
async function createLocalProvider(scriptNames: string[]) {
  return ScriptingAgent.setProvider({
    operation: "create",
    config: {
      name: "Local Gateway",
      baseURL: "http://127.0.0.1:8080/v1",
      apiType: "openAIChatCompletions",
      auth: { type: "none" },
      models: [{ id: "local-model", contextWindow: 32768 }]
    },
    middleware: { scriptNames }
  })
}

async function updateMiddleware(providerId: string, scriptNames: string[]) {
  const { revision } = await ScriptingAgent.getProviderMiddleware(providerId)
  return ScriptingAgent.setProviderMiddleware(providerId, { revision, scriptNames })
}
```

Use `getProviderMiddleware` with the ID from `listProviders`. `added` follows execution order. Each item has a `scriptName` (installed name), `name` (display name), and `isAvailable`. `available` lists eligible scripts that have yet to be added, with `scriptName` and `name`. If users edit the list in your script's UI, keep the `revision` from the list they started editing. For general discovery, use `Script.list({ entry: "agent_provider_middleware" })` and pass the returned `name` values.

`scriptNames` is the full list in execution order. An unchanged list whose bindings are all available returns the current state without a save prompt. Submitting an unchanged list with an unavailable entry still validates that entry. `setProviderMiddleware` works with saved built-in and custom connections. Run middleware writes from the app. They use the `scriptingAgent` permission, and the saved order applies wherever the connection is used.

Scripting saves middleware names and order by connection ID in `agent-provider-middleware.json` alongside the Provider settings. The file follows the Agent Settings storage location and syncs through iCloud or WebDAV when selected. Each device uses its own installed scripts. If an entry is unavailable on the device, `isAvailable` is `false` and requests that reach it report a middleware error.

A failed provider save restores the previous middleware list when the written revision still matches. An unreadable or invalid middleware file returns `storageUnavailable`.

Invalid arguments and duplicate names reject the change with `invalidArgument`. An uninstalled script or a script with no valid middleware entry rejects the entire write with `middlewareUnavailable`. The error includes `scriptName` and `reason` (`notInstalled` or `missingEntry`). If the revision, provider, or installation changes while a write is pending, reread the state after `conflict` and review the new order before retrying.

## Send the initial message automatically

Set `autoSend: true` to send the initial message once the new chat opens. The returned `sessionId` is available as soon as the message is submitted. In the keyboard, it is returned after the native handoff is saved, before the App opens and submits the message. Follow the chat for the reply and any tool approvals. Automatic sending requires `scriptingAgentRun` in addition to `scriptingAgent`.

```ts
async function sendNotes(notesPath: string) {
  return ScriptingAgent.openNewChat({
    autoSend: true,
    initialMessage: { text: "Summarize my notes.", attachments: [{ type: "file", path: notesPath }] }
  })
}
```

## Run Agent from a script or shortcut

`run` accepts the same `workspaceId`, `model`, `skillIds`, and `initialMessage` options. It uses `scriptingAgentRun`. To use it from Shortcuts, grant the script **Send Agent Messages** in Scripting first. Give the script **Files** access as needed for file attachments. This example passes the reply to the next action from `intent.tsx`.

```ts
import { Intent, Script } from "scripting"

async function main() {
  try {
    const input = Intent.textsParameter?.[0] ?? "List three ways to organize a reading list."
    const { text } = await ScriptingAgent.run({ initialMessage: { text: input } })
    Script.exit(Intent.text(text))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    Script.exit(Intent.text(message))
  }
}

main()
```

Both sending options require text or an attachment. Send Agent slash commands from the chat page. Background runs wait up to 25 seconds after submitting. A tool that needs approval can be reviewed in Agent. Subagent jobs, background or interactive shell commands, and local JavaScript tools require continuing in the chat. If `run` fails after submitting, its error can include `sessionId`, which you can use to find the conversation in Agent history. Common execution errors include `needsUserInteraction`, `timedOut`, `noTextResponse`, `interrupted`, and `providerFailure`.

Skill modifications affect the shared library. The skill list's `isUserManaged` flag identifies packages that support reading and editing through this API. The app handles editing of other installed packages. A workspace's selection stays independent of skill creation and editing.

History returns an `updatedAt` timestamp in Unix milliseconds. The usage total adds the recorded non-cached input, cache reads, cache writes, and output. A `null` usage value means no usable token record is available. Totals are for the saved conversation. Billing is handled by the provider.

To migrate from `Assistant.startConversation()` and `Assistant.present()`, pass your message and any images to `ScriptingAgent.openNewChat()`. The Agent page gives the user control of the first send. Use `Assistant.requestStreaming()` and `Assistant.requestStructuredData()` for direct model requests in scripts.
