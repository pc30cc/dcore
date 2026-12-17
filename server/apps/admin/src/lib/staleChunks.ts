/**
 * A deploy replaces the hashed chunks, so a tab opened before it fails to load a page it has not loaded yet. Such a
 * failure reloads the tab once (the new index names the new chunks); a second one within the window is a real error.
 */
const STORAGE_KEY = 'panel.chunkReloadAt';
const RELOAD_WINDOW_MS = 10_000;
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return CHUNK_ERROR.test(`${error.name} ${error.message}`);
}

/** Reloads the tab unless it already did so for this reason within the window; says whether it did. */
export function reloadOnceForNewBuild(now: number = Date.now(), reload: () => void = () => window.location.reload()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(STORAGE_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    window.sessionStorage.setItem(STORAGE_KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

/** Vite's own signal for a chunk (or its preloaded CSS) that did not load. */
export function watchStaleChunks(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForNewBuild()) event.preventDefault();
  });
}
