/**
 * Compatibility barrel. The implementation now lives in `shared/types.ts`,
 * `shared/storage.ts` and `shared/bridge.ts`; existing `./shared` imports keep working.
 * New code should import from the focused module it needs.
 */
export * from "./shared/types"
export * from "./shared/storage"
export * from "./shared/bridge"
