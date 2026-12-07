/**
 * Web variant (screenshot build only — scripts/screens): there is no file system on web, and
 * expo-file-system's Paths throw there, which aborted the recap screen's whole load. Recordings never
 * exist on web, so a stable placeholder URL is enough for the player card to render.
 */
export function chunkUri(recapId: string, relativePath: string): string {
  return `/demo-audio/${recapId}/${relativePath}`;
}
