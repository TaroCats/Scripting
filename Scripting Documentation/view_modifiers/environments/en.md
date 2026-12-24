The `environments` view modifier allows injecting specific environment values into the current view hierarchy.
It serves a role similar to SwiftUI’s `.environment()`, but with a more explicit and controlled design tailored for Scripting.

Currently, the modifier supports:

* `colorScheme` — overrides the light or dark appearance of descendant views
* `editMode` — controls editing behavior in views such as `List`
* `layoutDirection` — sets the layout direction for descendant views
* `openURL` — customizes how links are handled when tapped

These environment values affect all descendants within the modified view subtree.

---

## Modifier Definition

```ts
environments?: {
  colorScheme?: "light" | "dark";
  editMode?: Observable<EditMode>;
  layoutDirection?: "leftToRight" | "rightToLeft";
  openURL?: (url: string) => OpenURLActionResult;
};
```

---

## 1. editMode Environment

The `editMode` environment value controls the editing state of views that support editing behavior, such as `List` with row deletion or movement.

It must be provided as an `Observable<EditMode>` so views can reactively update when the editing state changes.

## EditMode Type

```ts
class EditMode {
  readonly value: "active" | "inactive" | "transient" | "unknown";
  readonly isEditing: boolean;

  static active(): EditMode;
  static inactive(): EditMode;
  static transient(): EditMode;
}
```

### Meaning of `value`

| Value       | Description                   |
| ----------- | ----------------------------- |
| `active`    | Editing mode is enabled       |
| `inactive`  | Editing mode is disabled      |
| `transient` | Temporary transitional state  |
| `unknown`   | Undefined or unexpected state |

On Mac, `EditButton` and `EnvironmentValuesReader` share the edit mode supplied by the script. In a `Form`, an observable `ForEach` with `editActions="move"` or `"all"` shows a reorder handle while editing. Drop the handle on another row to update the array once, or use the Move Up and Move Down accessibility actions.

---

## editMode Example

```tsx
const editMode = useObservable(() => EditMode.active())

<List
  environments={{
    editMode: editMode
  }}
>
  <ForEach
    editActions="all"
    data={items}
    builder={item => <Text key={item.id}>{item}</Text>}
  />
</List>
```

---

## 2. layoutDirection Environment

The `layoutDirection` environment value controls whether descendant views lay out from left to right or from right to left.

## Type

```ts
layoutDirection?: "leftToRight" | "rightToLeft";
```

## layoutDirection Example

```tsx
<HStack
  environments={{
    layoutDirection: "rightToLeft"
  }}
>
  <Text>First</Text>
  <Text>Second</Text>
</HStack>
```

---

## 3. openURL Environment

The `openURL` environment value customizes how URLs are handled when interacted with inside the view tree.
It overrides the default behavior of components such as `<Link>`.

This is useful for:

* Deciding whether URLs should open inside the app or externally
* Filtering or validating URLs
* Redirecting URLs to different handlers

## Function Signature

```ts
openURL?: (url: string) => OpenURLActionResult;
```

---

## OpenURLActionResult

```ts
class OpenURLActionResult {
  type: string;

  static handled(): OpenURLActionResult;
  static discarded(): OpenURLActionResult;

  static systemAction(options?: {
    url?: string;
    /**
     * Whether the system should prefer opening the URL in-app.
     * Requires iOS 26.0+.
     */
    prefersInApp: boolean;
  }): OpenURLActionResult;
}
```

### Result Behavior

| Method           | Meaning                                                     |
| ---------------- | ----------------------------------------------------------- |
| `handled()`      | The URL is considered fully handled; default behavior stops |
| `discarded()`    | The URL is ignored                                          |
| `systemAction()` | Requests the system to open a (possibly modified) URL       |

### iOS Requirement

* `prefersInApp` **requires iOS 26.0+**
* On earlier versions, the parameter may have no effect and system defaults will apply

---

## openURL Example

```tsx
<Group
  environments={{
    openURL: (url) => {
      return OpenURLActionResult.systemAction({
        url,
        prefersInApp: false   // Requires iOS 26.0+
      })
    }
  }}
>
  {urls.map(url =>
    <Link url={url}>{url}</Link>
  )}
</Group>
```

---

## Combined Example (editMode + openURL)

```tsx
const editMode = useObservable(() => EditMode.inactive())

<VStack
  environments={{
    editMode,
    layoutDirection: "leftToRight",
    openURL: (url) => {
      if (url.startsWith("https://safe.com")) {
        return OpenURLActionResult.systemAction({
          url,
          prefersInApp: true   // iOS 26.0+ only
        })
      }
      return OpenURLActionResult.discarded()
    }
  }}
>
  <Button
    title="Toggle Edit"
    action={() => {
      editMode.value = editMode.value.isEditing
        ? EditMode.inactive()
        : EditMode.active()
    }}
  />

  <List>
    ...
  </List>

  <Link url="https://safe.com">Safe Link</Link>
  <Link url="https://blocked.com">Blocked Link</Link>
</VStack>
```

---

## Notes & Behavior Summary

1. The `environments` modifier applies only to the subtree where it is used.
2. `editMode` must be an `Observable<EditMode>` for reactive updates.
3. `layoutDirection` accepts `"leftToRight"` or `"rightToLeft"`.
4. `openURL` replaces default URL-handling behavior for all descendant views.
5. Returning `handled()` stops further URL processing.
6. `systemAction()` delegates handling back to the system.
7. **`prefersInApp` requires iOS 26.0+** and may be ignored on earlier versions.
8. Scripting’s environment system is explicit—only the values you define are injected.


## colorScheme (local appearance)

```tsx
<VStack environments={{ colorScheme: "dark" }}>
  <Text foregroundStyle={{ light: "black", dark: "white" }}>Local dark content</Text>
</VStack>
```

Omit `colorScheme` to inherit the parent environment. It does not change the entire presentation, siblings or system appearance. Use `preferredColorScheme` for presentation appearance and `EnvironmentValuesReader` for local readings; `useColorScheme()` does not describe local overrides.

For colors or images resolved from a component's environment, place the override on a parent container and adaptive properties on child nodes so they read the overridden environment.

---

## Overlay arrangement stacking order (iOS 27.1+)

Set `environments={{ overlayArrangementZIndex: 1 }}` on arrangement content to set its relative overlay stacking order. The value is an integer; 0 is valid. Earlier systems ignore this environment override. This is distinct from the general view zIndex modifier. EnvironmentValuesReader can read overlayArrangementZIndex.
