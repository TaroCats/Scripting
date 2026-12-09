`LanguageModelSession` provides access to Apple Intelligence local language models through the Foundation Models framework. It allows scripts to perform on-device AI tasks such as text generation, structured JSON output, and streaming responses.

This API encapsulates system-level language model capabilities and supports:

* On-device AI inference (Apple Intelligence)
* JSON Schema structured output
* Streaming token responses
* Session-level resource management
* Controlled generation parameters

`LanguageModelSession` is a global API and does not require importing from the `scripting` module.

Mac app and widget scripts use the same `LanguageModelSession` API. It requires macOS 26 or later, an available Apple Intelligence model, and Scripting PRO. Use `LanguageModelSession.isAvailable` to check whether the system model is ready.

---

## Availability

`LanguageModelSession.isAvailable` returns a boolean. Read `LanguageModelSession.availability` to find out why the system model is unavailable.

| Reason | Meaning |
| --- | --- |
| `deviceNotEligible` | The device does not support Apple Intelligence. |
| `modelNotReady` | The model is not ready for use. |
| `appleIntelligenceNotEnabled` | Apple Intelligence is turned off. |
| `osNotSupported` | This version of iOS, iPadOS, or macOS does not provide the model API. |
| `unknown` | The system reported an unrecognized availability status. |

Use `LanguageModelSession.supportsLocale("en-US")` to check a BCP 47 identifier separately. Without an identifier it checks the current locale.

```ts
const availability = LanguageModelSession.availability
if (availability.status === "unavailable") console.log(availability.reason)
```

---

## Creating a Session

```ts
new LanguageModelSession(options?)
```

Parameters:

```ts
{
  instructions?: string
  tools?: readonly (LanguageModelTool | LanguageModelBuiltinTool)[]
}
```

Description:

* Creates a new language model session.
* `instructions` act as system-level guidance controlling model behavior.
* Instructions remain active throughout the session lifecycle.

Example:

```ts
const session = new LanguageModelSession({
  instructions: "You are a professional financial assistant."
})
```

---

## Calling Tools

Register tools in the session's `tools` option. Each tool supplies a unique `name`, a `description`, an object `parameters` schema and a `call` function. Parameters use the same JSON Schema subset as response schemas. The model can decide to call a tool during `respond` or `streamResponse`. The function may return JSON directly or asynchronously.

```ts
const catalog = [{ id: "A123", title: "Parking pass" }]
const session = new LanguageModelSession({
  tools: [{
    name: "lookup",
    description: "Look up a catalog entry by identifier",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    async call({ id }) {
      return catalog.find(item => item.id === id) ?? null
    },
  }],
})
const { content } = await session.respond("What is the title of item A123?")
```

The model can call multiple tools concurrently. A thrown error or rejected Promise fails the request with `code: "toolCallFailed"` and `toolName`. The session supports one active request. Cancelling a stream or disposing the session cancels its active native request and releases pending tool calls.

---

## Sending Images

On iOS, iPadOS, and macOS 27 or later, `respond` and `streamResponse` accept `images`. Each entry contains a script `UIImage` and an optional label. The model needs `capabilities.vision` for images and `capabilities.guidedGeneration` when the request also includes a schema.

Register `"ocr"` or `"barcode"` in `tools` to give the model Apple's OCR and barcode tools on physical iPhone and iPad devices and on Mac. These tools require `capabilities.toolCalling` and a unique label for each image in the request. The iOS simulator reports `unsupportedCapability` when registering these tools.

```ts
const session = new LanguageModelSession({ tools: ["ocr"] })
const result = await session.respond<{ isReceipt: boolean }>(
  "Use OCR if needed to decide whether the image named screenshot is a receipt.",
  {
    images: [{ image: screenshot, label: "screenshot" }],
    schema: {
      type: "object",
      properties: { isReceipt: { type: "boolean" } },
      required: ["isReceipt"],
    },
  }
)
```

On older systems, `session.capabilities` is `undefined`. Supplying images or registering a built-in image tool returns an error with code `osNotSupported`. Use `LanguageModelSession.availability` to check whether the system model is ready.

---

## Properties

## isResponding

```ts
readonly isResponding: boolean
```

Description:

* Indicates whether the model is currently generating a response.
* Useful for managing UI state.

---

## Prewarming the Model

```ts
prewarm(promptPrefix?: string): void
```

Description:

* Requests the system to load required model resources in advance.
* Reduces initial response latency.
* Optionally caches a prompt prefix.

Parameters:

```ts
promptPrefix?: string
```

Example:

```ts
session.prewarm("You are a JSON extraction assistant")
```

Recommended use cases:

* Before the user initiates an AI task
* When reducing first-token latency is important

---

## Generating Responses

```ts
respond<T>(prompt, options?)
```

Returns:

```ts
Promise<{
  content: string
  json: T | null
  usage?: LanguageModelUsage
}>
```

Description:

* Produces a complete response.
* With a schema, returns native JSON text in `content` and its decoded value in `json`. Plain-text responses have `json: null`.

Parameters:

```ts
{
  temperature?: number
  maxResponseTokens?: number
  images?: readonly LanguageModelImage[]
  toolCallingMode?: "allowed" | "disallowed"
  schema?: LanguageModelJSONSchema
}
```

Parameter details:

* `temperature`

  * Range: 0.0 ~ 1.0
  * Higher values increase randomness.
* `maxResponseTokens`

  * Positive integer limiting the number of tokens to generate.
* `schema`

  * A schema in the supported [JSON Schema 2020-12 subset](https://json-schema.org/draft/2020-12). Supported types are `object`, `array`, `string`, `number`, `integer`, and `boolean`. Strings and numbers can have a nonempty `enum`; arrays use a single `items` schema.


List required property names in the parent object’s `required` array. Omit it when all fields are optional. `description` is optional. You can declare `additionalProperties: false` to close an object. The model generates declared properties only. Unsupported keywords are reported with their schema path.

To migrate an older script, remove each property’s `required` flag and list the still-required names in the parent’s `required` array.

---

## Structured Output Example

```ts
const session = new LanguageModelSession()

const result = await session.respond(
  `Parse the following receipt:
  Parking fee
  Convention Center
  2026-02-09 12:23:45
  ¥19
  Credit card payment`,
  {
    schema: {
      type: "object",
      description: "Receipt JSON",
      properties: {
        amount: { type: "number", description: "Amount" },
        category: { type: "string", description: "Category", enum: ["parking", "food", "other"] },
        address: { type: "string", description: "Address" },
        isIncome: { type: "boolean", description: "Whether it is an income" }
      },
      required: ["amount", "category", "isIncome"]
    }
  }
)

console.log(result.content)
console.log(result.json)
```

---

## Streaming Responses

```ts
streamResponse(prompt, options?)
```

Returns:

```ts
Promise<ReadableStream<string>>
```

Description:

* Produces streaming output.
* Suitable for chat interfaces or incremental display.

Parameters:

```ts
{
  temperature?: number
  maxResponseTokens?: number
}
```

Example:

```ts
const stream = await session.streamResponse(
  "Tell a joke about a dog",
  { temperature: 0.7 }
)

let fullText = ""

for await (const chunk of stream) {
  console.log(chunk)
  fullText = chunk
}
```

---

### Stream with a schema

Both generation methods accept the same `temperature`, `maxResponseTokens`, and `schema` options. With a schema, each chunk contains `content` as JSON text and `json` as the accumulated partial value. Fields and array entries appear as they are generated. Strings can contain a prefix of an enum value, and numbers can change across snapshots.

```ts
const stream = await session.streamResponse<{ risk: "low" | "high"; score: number }>(
  "Classify this screenshot as low risk.",
  {
    schema: {
      type: "object",
      description: "Screenshot risk",
      properties: {
        risk: { type: "string", description: "Risk level", enum: ["low", "high"] },
        score: { type: "number", description: "Risk score", enum: [1, 5] }
      },
      required: ["risk", "score"]
    }
  }
)

for await (const { json } of stream) console.log(json.risk, json.score)
```

---

## Token Usage and Tool Modes

On iOS, iPadOS, and macOS 27 or later, `respond` includes `usage` for that response and `session.usage` reports cumulative usage. The fields are `inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, and `totalTokens`.

Choose `streamFormat: "snapshot"` to receive `{ content, json, usage }` objects from `streamResponse`. A text-only snapshot has `json: null`. Usage is cumulative for the current response. The default stream still emits text strings or structured snapshots according to whether a schema was supplied.

```ts
const stream = await session.streamResponse("Summarize the previous result.", {
  streamFormat: "snapshot",
  toolCallingMode: "disallowed",
})
for await (const { content, usage } of stream) {
  console.log(content, usage.totalTokens)
}
```

Set `toolCallingMode` to `"allowed"` to let the model choose when to call a tool, or to `"disallowed"` to answer without tools for this request. The default is `"allowed"`. On version 26, usage is absent and explicitly requesting either option reports `osNotSupported`.

## Request Errors

Errors include a readable message and a `code`. Common codes include `invalidArgument`, `invalidSchema`, `osNotSupported`, `modelUnavailable`, `unsupportedCapability`, `sessionBusy`, `sessionDisposed`, `incompleteResponse`, `toolCallFailed`, `contextLimitExceeded`, and `generationFailed`. An invalid schema includes its JSON Pointer in `path`, and tool failures include the `toolName`.

---

## Releasing Resources

```ts
dispose(): void
```

Description:

* Releases resources associated with the session.
* Recommended after finishing usage to reduce memory usage.

Example:

```ts
session.dispose()
```

---

## Complete Example

```tsx
import { Script } from "scripting"

console.present().then(() => {
  Script.exit()
})

async function run() {

  if (!LanguageModelSession.isAvailable) {
    console.log("Not supported on this device")
    return
  }

  const session = new LanguageModelSession({
    instructions: "You are a structured data extraction assistant."
  })

  session.prewarm("Parse receipt")

  const result = await session.respond(
    "Parse: Parking fee Convention Center ¥19",
    {
      temperature: 0.2,
      schema: {
        type: "object",
        description: "JSON result",
        properties: {
          amount: { type: "number", description: "Amount" },
          category: { type: "string", description: "Category" }
        },
        required: ["amount", "category"]
      }
    }
  )

  console.log(result.json)

  const stream = await session.streamResponse(
    "Tell a joke about a dog"
  )

  for await (const text of stream) {
    console.log(text)
  }

  session.dispose()
}

run()
```

---

## Best Practices

* Reuse a session for multiple requests when possible.
* Call `prewarm` before first use to reduce latency.
* Use `schema` for reliable structured output.
* Use `streamResponse` for long-form or interactive responses.
* Call `dispose` when finished to release resources.
