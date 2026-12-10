/**
 * Handles published by the player engine for the entry point.
 *
 * The widget and URL-scheme re-entry paths need to reach a mounted PlayerView without
 * keeping a React component reference in index.tsx. Each hook instance overwrites these
 * on mount and clears them on shutdown.
 */
export const playerRuntime: {
  shutdown: (() => Promise<void>) | null
  refreshNowPlaying: (() => Promise<void>) | null
} = {
  shutdown: null,
  refreshNowPlaying: null,
}
