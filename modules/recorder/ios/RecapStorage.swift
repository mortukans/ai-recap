import Foundation

/// On-disk layout for a recap's audio + manifest (AI_RECAP_TECHNICAL_ARCHITECTURE.md §5.3).
///   <AppSupport>/Recaps/<recapId>/manifest.json
///   <AppSupport>/Recaps/<recapId>/chunks/chunk_0001.m4a …
///
/// The Recaps tree uses `.completeUntilFirstUserAuthentication` so writes continue while the device
/// is locked (a locked recording must not stall) yet data is encrypted at rest (§ M1-7).
enum RecapStorage {
  private static let manifestQueue = DispatchQueue(label: "lv.airecap.recorder.manifest")
  /// Chunk entries not in manifest.json yet, by recap (manifestQueue only). When storage is full the
  /// manifest can't be rewritten either; an entry dropped then is audio no transcript would ever see.
  private static var pending: [String: [[String: Any]]] = [:]
  private static var retryScheduled = false

  static func recapsRoot() throws -> URL {
    // Documents directory so the JS layer (expo-file-system Paths.document) can resolve chunk URIs
    // for playback. Encrypted at rest via the protection key below.
    let base = try FileManager.default.url(
      for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let root = base.appendingPathComponent("Recaps", isDirectory: true)
    try FileManager.default.createDirectory(
      at: root,
      withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    return root
  }

  static func recapDirectory(for recapId: String) throws -> URL {
    let dir = try recapsRoot().appendingPathComponent(recapId, isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  /// Returns the `chunks/` subdirectory, creating it if needed.
  static func chunkDirectory(for recapId: String) throws -> URL {
    let dir = try recapDirectory(for: recapId).appendingPathComponent("chunks", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  /// Append a chunk entry to manifest.json, rewriting atomically (temp file + replace). An entry that
  /// can't be written is kept and written later, with the next one or as soon as there is space.
  static func appendToManifest(
    recapId: String, index: Int, relativePath: String,
    startOffset: Double, duration: Double, byteSize: Int
  ) {
    manifestQueue.async {
      pending[recapId, default: []].append([
        "index": index,
        "relativePath": relativePath,
        "startOffset": startOffset,
        "duration": duration,
        "byteSize": byteSize,
      ])
      flushManifest(recapId)
    }
  }

  private static func flushManifest(_ recapId: String) {
    guard let entries = pending[recapId], let root = try? recapsRoot() else { return }
    let dir = root.appendingPathComponent(recapId, isDirectory: true)
    guard FileManager.default.fileExists(atPath: dir.path) else { // the recording was deleted meanwhile
      pending[recapId] = nil
      return
    }
    let manifestURL = dir.appendingPathComponent("manifest.json")
    do {
      var manifest: [String: Any] = [:]
      if FileManager.default.fileExists(atPath: manifestURL.path) {
        // Unreadable right now → throw and retry; starting over would drop every earlier chunk.
        let data = try Data(contentsOf: manifestURL)
        manifest = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
      }
      manifest["recapId"] = recapId
      manifest["chunks"] = ((manifest["chunks"] as? [[String: Any]]) ?? []) + entries
      manifest["updatedAt"] = Date().timeIntervalSince1970 * 1000
      let out = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted])
      let tmp = manifestURL.appendingPathExtension("tmp")
      try out.write(to: tmp, options: .atomic)
      _ = try FileManager.default.replaceItemAt(manifestURL, withItemAt: tmp)
      pending[recapId] = nil
    } catch {
      guard !retryScheduled else { return }
      retryScheduled = true
      manifestQueue.asyncAfter(deadline: .now() + 2) {
        retryScheduled = false
        for id in Array(pending.keys) { flushManifest(id) }
      }
    }
  }
}
