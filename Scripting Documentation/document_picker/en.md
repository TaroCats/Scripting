The `DocumentPicker` class opens the platform's system picker for selecting files or directories and exporting data from a script.

On Mac, the picker opens in the script window or the script library window that started the run. Plain selections grant access for the current run. Bookmark selections save a reusable system grant. On macOS, `shouldShowFileExtensions` has no effect. The system picker controls whether extensions are visible. Exporting one file opens a Save dialog. Exporting multiple files asks for a folder and fails if a file would overwrite an existing item.

## Type Definitions

### `PickFilesOption`

Options for configuring file selection with `pickFiles`.

- **`initialDirectory`** (optional)  
  - *Type*: `string`
  - *Description*: Specifies the initial directory that the document picker displays.

- **`types`** (optional)  
  - *Type*: `string[]`
  - *Description*: An array of uniform type identifiers (UTIs) for the document picker to display. For more details, see [Uniform Type Identifiers](https://developer.apple.com/documentation/uniformtypeidentifiers/uttype-swift.struct).

- **`shouldShowFileExtensions`** (optional)  
  - *Type*: `boolean`
  - *Description*: Controls whether file extensions are visible on iOS and iPadOS. Defaults to `true` on those platforms.

- **`allowsMultipleSelection`** (optional)  
  - *Type*: `boolean`
  - *Description*: Allows selecting multiple files. Defaults to `false`.

### `PickFileBookmarkOptions`

Options for picking a file and saving it as a persistent bookmark.

- **`preferredName`** (optional)
  - *Type*: `string`
  - *Description*: The preferred bookmark name. If omitted, the selected file name is used. If the name already exists, the user will be asked to choose another name.

- **`initialDirectory`** (optional)
  - *Type*: `string`
  - *Description*: Specifies the initial directory that the document picker displays.

- **`types`** (optional)
  - *Type*: `string[]`
  - *Description*: An array of uniform type identifiers (UTIs) for the document picker to display.

- **`shouldShowFileExtensions`** (optional)
  - *Type*: `boolean`
  - *Description*: Controls whether file extensions are visible on iOS and iPadOS. Defaults to `true` on those platforms.

### `PickDirectoryBookmarkOptions`

Options for picking a directory and saving it as a persistent bookmark.

- **`preferredName`** (optional)
  - *Type*: `string`
  - *Description*: The preferred bookmark name. If omitted, the selected directory name is used. If the name already exists, the user will be asked to choose another name.

- **`initialDirectory`** (optional)
  - *Type*: `string`
  - *Description*: Specifies the initial directory that the document picker displays.

### `DocumentPickerBookmarkResult`

The result returned after saving a bookmark.

- **`path`**
  - *Type*: `string`
  - *Description*: The selected file or directory path.

- **`bookmarkName`**
  - *Type*: `string`
  - *Description*: The saved bookmark name. This may differ from `preferredName` if the user renamed it.

### `ExportFilesOptions`

Options for exporting files using `exportFiles`.

- **`initialDirectory`** (optional)  
  - *Type*: `string`
  - *Description*: Specifies the initial directory that the document picker displays.

- **`files`**  
  - *Type*: `Array<{ data: Data; name: string }>`
  - *Description*: An array of files to be exported. Each file object must contain:
    - **`data`**: The file data.
    - **`name`**: The file name.

## Class Methods

### `DocumentPicker.pickFiles(options?: PickFilesOption): Promise<string[]>`

Allows users to pick files from the Files app.

#### Parameters
- **`options`** (optional): `PickFilesOption`  
  - Configuration options for file selection.

#### Returns
- A promise that resolves with an array of file paths (`string[]`).

#### Example
```typescript
async function run() {
  const imageFilePath = await DocumentPicker.pickFiles()
  if (imageFilePath != null) {
    // Handle the selected file paths
  }
}
run()
```

### `DocumentPicker.pickDirectory(initialDirectory?: string): Promise<string | null>`

Allows users to pick a directory from the Files app.

#### Parameters
- **`initialDirectory`** (optional): `string`  
  - The initial directory that the document picker displays.

#### Returns
- A promise that resolves with the selected directory path as a `string`, or `null` if the user canceled the picker.

#### Example
```typescript
const selectedDirectory = await DocumentPicker.pickDirectory()
if (selectedDirectory == null) {
  // User canceled the picker
}
```

### `DocumentPicker.pickFileBookmark(options?: PickFileBookmarkOptions): Promise<DocumentPickerBookmarkResult | null>`

Allows users to pick a file from the Files app and save it as a persistent security-scoped bookmark.

`pickFiles` only starts access for the current script run and releases it when the script is destroyed or `stopAcessingSecurityScopedResources()` is called. `pickFileBookmark` stores a bookmark so future script runs can access the selected file through `FileManager.bookmarkedPath(bookmarkName)`.

#### Parameters
- **`options`** (optional): `PickFileBookmarkOptions`
  - Configuration options for file selection and the bookmark name.

#### Returns
- A promise that resolves with `{ path, bookmarkName }`, or `null` if the user canceled the picker or bookmark naming.

#### Example
```typescript
const result = await DocumentPicker.pickFileBookmark({
  preferredName: "My Config",
  types: ["public.json"],
})

if (result != null) {
  console.log(result.path)
  console.log(FileManager.bookmarkedPath(result.bookmarkName))
}
```

### `DocumentPicker.pickDirectoryBookmark(options?: PickDirectoryBookmarkOptions): Promise<DocumentPickerBookmarkResult | null>`

Allows users to pick a directory from the Files app and save it as a persistent security-scoped bookmark.

`pickDirectory` only starts access for the current script run and releases it when the script is destroyed or `stopAcessingSecurityScopedResources()` is called. `pickDirectoryBookmark` stores a bookmark so future script runs can access the selected directory through `FileManager.bookmarkedPath(bookmarkName)`.

#### Parameters
- **`options`** (optional): `PickDirectoryBookmarkOptions`
  - Configuration options for directory selection and the bookmark name.

#### Returns
- A promise that resolves with `{ path, bookmarkName }`, or `null` if the user canceled the picker or bookmark naming.

#### Example
```typescript
const result = await DocumentPicker.pickDirectoryBookmark({
  preferredName: "Workspace",
})

if (result != null) {
  const directory = FileManager.bookmarkedPath(result.bookmarkName)
  console.log(directory)
}
```

### `DocumentPicker.exportFiles(options: ExportFilesOptions): Promise<string[]>`

Exports files to the Files app.

#### Parameters
- **`options`**: `ExportFilesOptions`  
  - Configuration options for file export, including file data and names.

#### Returns
- A promise that resolves with an array of exported file paths (`string[]`).

#### Example
```typescript
async function run() {
  const textContent = "Hello Scripting!"
  const result = await DocumentPicker.exportFiles({
    files: [
      {
        data: Data.fromString(textContent)!,
        name: 'greeting.txt',
      }
    ]
  });

  if (result.length > 0) {
    console.log('Exported files: ', result)
  }
}
run()
```

### `DocumentPicker.stopAcessingSecurityScopedResources(): void`

Relinquishes access to security-scoped resources, like files or directories accessed via the document picker. Use this method when you no longer need access to these resources to ensure your app manages resources efficiently.
