`ShareSheet.present(items)` opens the system share picker for text, URLs, local files, and `UIImage` values. It resolves to `true` after a share succeeds and to `false` when the picker is dismissed without sharing. An error reported by the system rejects the promise.

On Mac, the share picker opens from the visible script window or the script library window that started the run. Available destinations depend on macOS and the services installed on that Mac. File URLs must be accessible to the script.
