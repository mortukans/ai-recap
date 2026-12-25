// Tests of the real RecordingEngine.swift: chunk files, manifest and recovery when storage fails.
// Buffers are handed to the engine directly, so no microphone is needed. Run with run.sh (macOS + Xcode).
import AVFoundation
import Foundation

setvbuf(stdout, nil, _IONBF, 0)
NSSetUncaughtExceptionHandler { e in print("EXCEPTION \(e.name.rawValue): \(e.reason ?? "")\n" + e.callStackSymbols.joined(separator: "\n")) }
var failures = 0
func check(_ ok: Bool, _ what: String) {
  print(ok ? "PASS \(what)" : "FAIL \(what)")
  if !ok { failures += 1 }
}

let rate = 48000.0
let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
func tone(_ seconds: Double) -> AVAudioPCMBuffer {
  let n = AVAudioFrameCount(rate * seconds)
  let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: n)!
  b.frameLength = n
  for i in 0..<Int(n) { b.floatChannelData![0][i] = 0.3 * sinf(Float(i) * 0.05) }
  return b
}

final class Log { var events: [(String, [String: Any])] = []; func count(_ n: String) -> Int { events.filter { $0.0 == n }.count } }

func makeEngine(_ id: String, chunkSeconds: Double) throws -> (RecordingEngine, Log) {
  let e = RecordingEngine()
  let log = Log()
  e.onEvent = { name, payload in if name != "level" && name != "duration" { log.events.append((name, payload)) } }
  e.recapId = id
  e.chunkSeconds = chunkSeconds
  e.fileSampleRate = rate
  e.fileChannels = 1
  e.recapDir = try RecapStorage.chunkDirectory(for: id)
  try e.writeQueue.sync { try e.openNextChunk() }
  e.state = .recording
  return (e, log)
}
func feed(_ e: RecordingEngine, _ seconds: Double) {
  for _ in 0..<Int((seconds / 0.1).rounded()) { e.writeQueue.sync { e.appendBuffer(tone(0.1)) } }
}
func manifest(_ id: String) -> [[String: Any]] {
  Thread.sleep(forTimeInterval: 0.3)
  guard let url = try? RecapStorage.recapDirectory(for: id).appendingPathComponent("manifest.json"),
        let d = try? Data(contentsOf: url), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [] }
  return j["chunks"] as? [[String: Any]] ?? []
}
func playableSeconds(_ id: String, _ chunk: [String: Any]) -> Double {
  guard let dir = try? RecapStorage.recapDirectory(for: id), let rel = chunk["relativePath"] as? String,
        let f = try? AVAudioFile(forReading: dir.appendingPathComponent(rel)) else { return -1 }
  return Double(f.length) / f.processingFormat.sampleRate
}

// 1. Normal rotation: every chunk is listed and playable, nothing missing.
do {
  let id = "t-rotate-\(UUID().uuidString)"
  let (e, log) = try makeEngine(id, chunkSeconds: 5)
  feed(e, 12)
  let r = try e.finish()
  let m = manifest(id)
  check(m.count == 3 && r.chunkCount == 3 && log.count("chunkClosed") == 3, "rotation: 12 s in 5 s chunks -> 3 chunks (\(m.count))")
  check(abs(r.durationSeconds - 12) < 0.05, "rotation: duration \(r.durationSeconds)")
  let audio = m.map { playableSeconds(id, $0) }.reduce(0, +)
  check(abs(audio - 12) < 0.3, "rotation: playable audio \(audio) s")
}

// 2. A new chunk cannot be created for a while (storage), then can again: earlier audio kept, JS told,
//    recording continues by itself.
do {
  let id = "t-storage-\(UUID().uuidString)"
  let (e, log) = try makeEngine(id, chunkSeconds: 5)
  let good = e.recapDir!
  feed(e, 4)
  e.recapDir = URL(fileURLWithPath: "/this/does/not/exist")
  feed(e, 3) // rotation at 5 s fails
  check(log.events.contains { $0.0 == "error" && $0.1["code"] as? String == "recorder/storage" }, "storage: JS is told")
  check(manifest(id).count == 1, "storage: the finished chunk is safe")
  e.recapDir = good
  Thread.sleep(forTimeInterval: 2.2)
  feed(e, 3)
  let r = try e.finish()
  let m = manifest(id)
  check(m.count == 2 && r.chunkCount == 2, "storage: recording continued in a new chunk (\(m.count))")
  let audio = m.map { playableSeconds(id, $0) }
  check(audio.count == 2 && abs(audio[0] - 5) < 0.2 && abs(audio[1] - 3) < 0.2, "storage: playable \(audio)")
  check(abs(r.durationSeconds - 8) < 0.05, "storage: duration counts only recorded audio (\(r.durationSeconds))")
}

// 3. Writing into the open chunk fails (the file is only readable): audio so far is kept, a new chunk follows.
do {
  let id = "t-write-\(UUID().uuidString)"
  let (e, log) = try makeEngine(id, chunkSeconds: 60)
  feed(e, 3)
  e.writeQueue.sync { e.closeCurrentChunk() }
  let closed = e.recapDir!.appendingPathComponent("chunk_0001.m4a")
  e.writeQueue.sync { e.currentFile = try? AVAudioFile(forReading: closed); e.chunkIndex = 2 }
  feed(e, 0.2)
  check(log.count("error") == 1, "write failure: reported once (\(log.count("error")))")
  Thread.sleep(forTimeInterval: 2.2)
  feed(e, 2)
  let r = try e.finish()
  check(abs(r.durationSeconds - 5) < 0.05, "write failure: 3 s + 2 s kept (\(r.durationSeconds))")
}

// 4. A chunk nothing was written into leaves no empty entry behind.
do {
  let id = "t-empty-\(UUID().uuidString)"
  let (e, log) = try makeEngine(id, chunkSeconds: 60)
  let r = try e.finish()
  check(r.chunkCount == 0 && manifest(id).isEmpty && log.count("chunkClosed") == 0, "empty chunk: not listed")
}

// 5. Paused, then the engine had to be torn down: resume must rebuild (or fail), never claim to record.
do {
  let id = "t-broken-\(UUID().uuidString)"
  let (e, _) = try makeEngine(id, chunkSeconds: 60)
  feed(e, 2)
  try e.pause()
  e.captureBroken = true
  let resumed = (try? e.resume()) != nil
  check(resumed == (e.state == .recording) && resumed == e.audioEngine.isRunning, "broken engine: state is truthful (resumed=\(resumed))")
  let r = try e.finish()
  check(r.durationSeconds >= 1.95, "broken engine: audio before the pause kept (\(r.durationSeconds))")
}

// 6. Storage is so full that the chunk list (manifest) can't be rewritten when a chunk closes: the entry must
//    not be lost — it follows by itself once there is space, and later chunks don't push it out.
do {
  let id = "t-manifest-\(UUID().uuidString)"
  let (e, _) = try makeEngine(id, chunkSeconds: 5)
  let dir = try RecapStorage.recapDirectory(for: id)
  func lock(_ on: Bool) { try? FileManager.default.setAttributes([.posixPermissions: on ? 0o555 : 0o755], ofItemAtPath: dir.path) }
  feed(e, 5) // chunk 1 listed
  let before = manifest(id).count
  lock(true)
  feed(e, 5) // chunk 2 closes, the list can't be written
  let during = manifest(id).count
  lock(false)
  Thread.sleep(forTimeInterval: 2.5)
  check(before == 1 && during == 1 && manifest(id).count == 2, "manifest: a missed entry follows by itself (\(before), \(during), \(manifest(id).count))")
  lock(true)
  feed(e, 5) // chunk 3 missed
  _ = manifest(id)
  lock(false)
  feed(e, 5) // chunk 4
  let r = try e.finish()
  let m = manifest(id)
  check(m.compactMap { $0["index"] as? Int } == [1, 2, 3, 4] && r.chunkCount == 4, "manifest: all chunks listed once, in order (\(m.compactMap { $0["index"] as? Int }))")
  check(abs(m.map { playableSeconds(id, $0) }.reduce(0, +) - 20) < 0.4, "manifest: all audio playable")
}

print(failures == 0 ? "ALL PASS" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
