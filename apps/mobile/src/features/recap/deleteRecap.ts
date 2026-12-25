import { Directory, Paths } from 'expo-file-system';

import { recapsRepo } from '../../db';
import { clearOrphanedRecapPrefs, clearRecapPrefs } from '../../lib/prefs';
import { processingCoordinator } from '../../processing/coordinator';

/**
 * Permanently delete a recap: anything still working on it, its DB rows, its cached text, and the audio
 * folder the native recorder wrote under Documents/Recaps/<id>/. Audio removal is best-effort — a
 * missing folder must never block the delete.
 */
export async function deleteRecapCompletely(recapId: string): Promise<void> {
  await processingCoordinator.discard(recapId); // first, so nothing writes (or sends audio) after the delete
  await recapsRepo.deleteRecap(recapId);
  await clearRecapPrefs(recapId);
  try {
    const dir = new Directory(Paths.document, 'Recaps', recapId);
    if (dir.exists) dir.delete();
  } catch {
    /* audio folder already gone or locked; DB row is the source of truth */
  }
}

/** Launch sweep: content of recaps that no longer exist (see recapsRepo.deleteOrphanedContent). */
export async function sweepDeletedRecaps(): Promise<void> {
  await recapsRepo.deleteOrphanedContent();
  await clearOrphanedRecapPrefs(await recapsRepo.listRecapIds());
}
