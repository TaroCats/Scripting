`NavigationStack.path` provides **observable, programmatic control over the navigation stack**. It allows direct manipulation of the navigation history using a bound observable array.

It enables:

* Programmatic navigation
* Multi-level stack control
* Returning to the root view
* Dynamic page resolution via `NavigationDestination`

---

## 1. API Definition

```ts
type NavigationStackProps = {
  path?: Observable<string[]>
  backGesture?: {
    enabled?: boolean
    onEnded?: (event: { completed: boolean }) => void
  }
  ...
}

declare const NavigationStack: FunctionComponent<NavigationStackProps>
```

---

## Mac trackpad back gestures

Pass `backGesture` to enable swiping in a Mac app script window on macOS 14 or later. Place the pointer within 28 points of the stack’s left edge and swipe right with two fingers. Enable page swipes in System Settings. You can swipe immediately without pausing. When a touch count is available, the app requires two fingers. Otherwise, a mouse that sends the same precise horizontal scroll gestures may also trigger Back. Built-in and external trackpads use the same rules. Natural scrolling does not change the required finger direction.

```tsx
<NavigationStack
  backGesture={{
    enabled: true,
    onEnded: ({ completed }) => console.log(completed)
  }}
>
  <NavigationLink title="Details" destination={<Text>Details</Text>} />
</NavigationStack>
```

The host moves the page and handles snapback. Reduce Motion skips the interactive displacement. `onEnded` receives `completed: true` after one page pops, or `false` when a recognized gesture is cancelled. A bound `path` updates automatically. Do not pop it a second time. A `NavigationLink` without a bound path works too. The root page, ordinary Back button and unrecognized input do not trigger the callback.

Omit the option to keep the existing behavior. Horizontal scrolling, tables and text editing take precedence. Set `enabled: false` during custom canvas interactions or text selection. Mouse drags and ordinary wheel scrolling do not trigger Back. A `DragGesture` cannot identify a two-finger swipe. The native Back button remains available with VoiceOver or when swiping is disabled or unavailable. Other platforms and widgets ignore this option.

---

## 2. Type and Semantics of path

```ts
path?: Observable<string[]>
```

`path` is an observable string array representing the **current navigation stack**.

Rules:

* Each `string` represents a unique page identifier
* The array order defines the navigation order
* The last element is the currently visible page
* An empty array represents the root view

Examples:

```ts
[]
```

Represents the root view

```ts
["a"]
```

Represents navigation to page `a`

```ts
["a", "b"]
```

Represents navigation to page `a`, then to page `b`, with `b` as the active page

---

## 3. Basic Usage Example

```tsx
function Page() {
  const path = useObservable<string[]>(["a"])

  return <NavigationStack
    path={path}
  >
    <VStack
      navigationTitle="Navigation Demo"
      navigationDestination={
        <NavigationDestination>
          {(page) =>
            <VStack>
              <Text>
                Current page:
                {page}
              </Text>
              {path.value.length > 1
                && <Button
                  title="Go to Root"
                  action={() => {
                    path.setValue([])
                  }}
                />}
            </VStack>
          }
        </NavigationDestination>
      }
    >
      <Button
        title="Show page a"
        action={() => {
          path.setValue(["a"])
        }}
      />
      <Button
        title="Show page b"
        action={() => {
          path.setValue(["b"])
        }}
      />
      <Button
        title="Show page a then b"
        action={() => {
          path.setValue(["a", "b"])
        }}
      />
    </VStack>
  </NavigationStack>
}
```

---

## 4. How path Controls Navigation

### 4.1 path as the Single Source of Navigation State

When `path` is bound:

* The full navigation stack is determined exclusively by `path.value`
* UI navigation state stays fully synchronized with `path`
* Implicit push/pop navigation is replaced by explicit state control

---

### 4.2 Pushing Pages

```ts
path.setValue(["a"])
```

System behavior:

* Pushes page `a` onto the stack
* Displays page `a`

```ts
path.setValue(["a", "b"])
```

System behavior:

* Pushes page `a`
* Then pushes page `b`
* Displays page `b`

---

### 4.3 Popping Pages and Returning to Root

```ts
path.setValue([])
```

System behavior:

* Clears the entire navigation stack
* Immediately returns to the root view

To go back exactly one level, drop the last element:

```ts
path.setValue(path.value.slice(0, -1))
```

> **Use `path` to go back — not `Navigation.useDismiss()`.**
> Inside a page pushed by a bound `path`, `useDismiss()` does not pop that level.
> It resolves to whatever presented the surrounding UI, so calling it closes the
> whole presented screen instead of returning one step. `path` is the single
> source of truth for a bound stack, so every push and pop should go through it.

---

## 5. Relationship Between path and NavigationDestination

`NavigationDestination` dynamically renders destination views based on the **current value of `path`**:

```tsx
<NavigationDestination>
  {(page) => ...}
</NavigationDestination>
```

Rules:

* `page` is always equal to the **last element of `path.value`**
* When `path` changes:

  * `page` updates automatically
  * The destination view re-renders automatically

Mapping result examples:

```ts
["a"]        -> page === "a"
["a", "b"]   -> page === "b"
```

---

## 6. Controlling Navigation with Buttons

Navigate to page `a`:

```ts
path.setValue(["a"])
```

Navigate to page `b`:

```ts
path.setValue(["b"])
```

Navigate through multiple pages:

```ts
path.setValue(["a", "b"])
```

Return to the root view:

```ts
path.setValue([])
```

---

## 7. Synchronization with System Back Gestures

When the user navigates back using:

* The system back gesture
* The navigation bar back button

Then:

* `path.value` is automatically updated
* The navigation stack and UI remain fully synchronized
* No manual back handling is required

---

## 8. Typical Use Cases

`NavigationStack.path` is suitable for:

* Deep linking
* Multi-step navigation flows
* Programmatic routing
* Script-driven navigation
* Navigation state restoration
* Wizard-style navigation
* Cross-page navigation control

---

## 9. Common Errors

### 9.1 Incorrect Initialization

Incorrect:

```ts
const path = useObservable<string[]>(null)
```

Correct:

```ts
const path = useObservable<string[]>([])
```

---

### 9.2 Invalid Path Element Types

Incorrect:

```ts
path.setValue([1, 2])
```

Correct:

```ts
path.setValue(["1", "2"])
```

Currently, only `string[]` is supported as the navigation path type.

---

## 10. Difference Between Using path and Default NavigationStack

| Feature                   | Without path  | With path        |
| ------------------------- | ------------- | ---------------- |
| Manual push/pop           | Supported     | Not recommended  |
| Programmatic navigation   | Not supported | Fully supported  |
| Multi-level routing       | Limited       | Fully supported  |
| State restoration         | Difficult     | Simple           |
| Centralized routing state | Not available | Fully controlled |
