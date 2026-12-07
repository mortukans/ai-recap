import AVFoundation
import Foundation

/// Core capture engine: AVAudioEngine input-node tap → rotating AAC (.m4a) chunk files, with an
/// atomically-rewritten manifest for crash recovery (AI_RECAP_TECHNICAL_ARCHITECTURE.md §7).
///
/// First working implementation (M1-3): records at the microphone's native format straight to AAC to
/// avoid sample-rate conversion bugs. Downsampling to 16 kHz for transcription happens later (M2).
final class RecordingEngine {
  struct RecordResult { let durationSeconds: Double; let chunkCount: Int }

  enum State { case idle, recording, paused, finishing }

  /// (eventName, payload) — bridged to JS by RecorderModule.
  var onEvent: ((String, [String: Any]) -> Void)?

  private let audioEngine = AVAudioEngine()
  private let writeQueue = DispatchQueue(label: "lv.airecap.recorder.write")

  private var state: State = .idle
  private var recapId: String = ""
  private var recapDir: URL?
  private var chunkSeconds: Double = 60
  /// AAC encoder bitrate for chunk files. 64 kbps = "Standard"; a higher value = "High" (set per start()).
  private var chunkBitRate: Int = 64000

  private var currentFile: AVAudioFile?
  private var tapFormat: AVAudioFormat?
  private var fileSampleRate: Double = 48000
  private var fileChannels: AVAudioChannelCount = 1

  private var chunkIndex: Int = 0
  private var framesInChunk: AVAudioFrameCount = 0
  private var accumulatedSeconds: Double = 0
  private var lastEmittedSecond: Int = -1
  private var observersRegistered = false
  /// Set while the system (call/Siri) paused us, so `.ended` only auto-resumes what it interrupted.
  private var pausedBySystem = false

  // MARK: - Permission

  static func requestPermission() async -> Bool {
    await withCheckedContinuation { continuation in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        continuation.resume(returning: granted)
      }
    }
  }

  static func permissionStatus() -> String {
    switch AVAudioSession.sharedInstance().recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  // MARK: - Session

  /// Configure + activate the capture session.
  /// `.mixWithOthers` is the important bit: it makes our session *non-exclusive*, so activation no
  /// longer has to interrupt whatever already owns audio (iOS Screen Recording / ReplayKit, a VoIP or
  /// Teams call, another recorder). Without it, `setActive(true)`/`AVAudioEngine.start()` fails with a
  /// "can't interrupt others / busy" error whenever another session is live — the mic is actually free
  /// (other apps like ChatGPT record fine) but our exclusive request loses. See start()'s retry ladder.
  /// `minimal` is the last-ditch category: `.record` only, the lightest session that still captures the
  /// mic, used when even a mixable `.playAndRecord` won't activate.
  private func configureSession(minimal: Bool = false) throws {
    let session = AVAudioSession.sharedInstance()
    if minimal {
      // `.record` can't take `.defaultToSpeaker` (playback-only option); keep it to input routing.
      try session.setCategory(.record, mode: .default, options: [.mixWithOthers, .allowBluetooth])
    } else {
      try session.setCategory(
        .playAndRecord,
        mode: .default,
        options: [.mixWithOthers, .allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
      )
    }
    try session.setActive(true)
    if !observersRegistered {
      registerInterruptionObservers()
      observersRegistered = true
    }
  }

  /// (Re)install the input tap using the input node's *current* format. Called on start and after any
  /// route change / media-services reset, since the hardware format can change underneath us.
  private func installTap() {
    let input = audioEngine.inputNode
    let format = input.outputFormat(forBus: 0)
    self.tapFormat = format
    self.fileSampleRate = format.sampleRate > 0 ? format.sampleRate : 48000
    self.fileChannels = max(1, format.channelCount)
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
      self?.writeQueue.async { self?.appendBuffer(buffer) }
    }
  }

  // MARK: - Lifecycle

  func start(recapId: String, chunkSeconds: Double, sampleRate: Double, bitRate: Double) throws {
    guard state == .idle else { return }
    self.recapId = recapId
    self.chunkSeconds = max(5, chunkSeconds)
    self.chunkBitRate = bitRate > 0 ? Int(bitRate) : 64000
    self.chunkIndex = 0
    self.accumulatedSeconds = 0
    self.lastEmittedSecond = -1

    // Retry ladder. The audio session/engine can be left contended by prior playback, a system
    // interruption, iOS Screen Recording, or another app holding the mic — setActive/AVAudioEngine.start()
    // then throws an avfaudio error (e.g. 560226676, or a "can't interrupt / busy" code). Each rung fully
    // resets the stack first; a short sleep lets the previous setActive(false) settle before we reactivate
    // (back-to-back activate/deactivate is itself a common failure). The final rung drops to a minimal
    // `.record` session, the most likely to activate alongside a session that refuses to yield.
    //   1) mixable .playAndRecord            (clean attempt)
    //   2) reset + mixable .playAndRecord    (clears leftover/contended state)
    //   3) reset + minimal .record           (coexists with Screen Recording / VoIP)
    let attempts: [(minimal: Bool, resetFirst: Bool)] = [(false, false), (false, true), (true, true)]
    var lastError: Error?
    for attempt in attempts {
      do {
        if attempt.resetFirst {
          resetAudioStack()
          self.chunkIndex = 0
          self.accumulatedSeconds = 0
          Thread.sleep(forTimeInterval: 0.2) // start() runs off the main thread; brief settle, no UI jank
        }
        try beginCapture(minimal: attempt.minimal)
        return
      } catch {
        lastError = error
      }
    }
    // Every rung failed — surface it to JS, which shows the friendly "audio busy" message.
    if let lastError { throw lastError }
  }

  private func beginCapture(minimal: Bool = false) throws {
    try configureSession(minimal: minimal)
    self.recapDir = try RecapStorage.chunkDirectory(for: recapId)

    // Read the input format only after the session is active; each chunk file is opened in that
    // format, so the tap must be installed before the first chunk is opened.
    installTap()
    try openNextChunk()

    audioEngine.prepare()
    try audioEngine.start()
    state = .recording
  }

  /// Tear the capture path down to a clean slate so a retried `start()` can acquire the mic afresh.
  private func resetAudioStack() {
    audioEngine.inputNode.removeTap(onBus: 0) // no-op if none installed
    if audioEngine.isRunning { audioEngine.stop() }
    audioEngine.reset()
    currentFile = nil
    framesInChunk = 0
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func pause() throws {
    guard state == .recording else { return }
    pausedBySystem = false
    audioEngine.pause()
    writeQueue.sync { closeCurrentChunk() }
    state = .paused
  }

  func resume() throws {
    guard state == .paused else { return }
    // After a phone call the session may have been deactivated by the system.
    try AVAudioSession.sharedInstance().setActive(true)
    try writeQueue.sync { try openNextChunk() }
    try audioEngine.start()
    state = .recording
    pausedBySystem = false
    onEvent?("resumed", [:])
  }

  /// Rebuild the capture path when the input hardware changed (AirPods connected/disconnected,
  /// media services reset). Closes the current chunk (never losing completed audio), re-reads the
  /// input format, opens a fresh chunk and restarts the engine.
  private func restartCapture(reason: String) {
    guard state == .recording else { return }
    audioEngine.inputNode.removeTap(onBus: 0)
    audioEngine.stop()
    writeQueue.sync { closeCurrentChunk() }
    do {
      try AVAudioSession.sharedInstance().setActive(true)
      installTap()
      try writeQueue.sync { try openNextChunk() }
      audioEngine.prepare()
      try audioEngine.start()
      onEvent?("resumed", ["reason": reason])
    } catch {
      state = .paused
      onEvent?("interrupted", ["reason": reason])
      onEvent?("error", ["code": "recorder/route-restart-failed", "message": "\(error)"])
    }
  }

  func finish() throws -> RecordResult {
    state = .finishing
    audioEngine.inputNode.removeTap(onBus: 0)
    audioEngine.stop()
    writeQueue.sync { closeCurrentChunk() }
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    let result = RecordResult(durationSeconds: accumulatedSeconds, chunkCount: chunkIndex)
    state = .idle
    return result
  }

  func addMarker(label: String?) {
    // Markers captured against the current offset; persisted by JS. UI is Phase 2 (Product Plan §4).
  }

  func teardown() {
    if audioEngine.isRunning {
      audioEngine.inputNode.removeTap(onBus: 0)
      audioEngine.stop()
    }
    NotificationCenter.default.removeObserver(self)
  }

  // MARK: - Capture (runs on writeQueue)

  /// Perceptual input level 0…1 from a buffer (RMS → dBFS → mapped over a 50 dB window).
  private func level(of buffer: AVAudioPCMBuffer) -> Double {
    let frames = Int(buffer.frameLength)
    guard frames > 0 else { return 0 }
    var sum: Float = 0
    if let ch = buffer.floatChannelData {
      let p = ch[0]
      for i in 0..<frames { sum += p[i] * p[i] }
    } else if let ch = buffer.int16ChannelData {
      let p = ch[0]
      for i in 0..<frames { let v = Float(p[i]) / 32768; sum += v * v }
    } else {
      return 0
    }
    let rms = sqrt(sum / Float(frames))
    let db = 20 * log10(max(rms, 1e-7))
    let norm = (Double(db) + 50) / 50   // -50 dBFS → 0, 0 dBFS → 1
    return min(1, max(0, norm))
  }

  private func appendBuffer(_ buffer: AVAudioPCMBuffer) {
    guard let file = currentFile, buffer.frameLength > 0 else { return }
    do {
      try file.write(from: buffer)
    } catch {
      onEvent?("error", ["code": "recorder/capture-failed", "message": "\(error)"])
      return
    }
    framesInChunk += buffer.frameLength
    onEvent?("level", ["level": level(of: buffer)])

    // Emit a duration tick at most once per second (total elapsed across chunks).
    let total = accumulatedSeconds + Double(framesInChunk) / fileSampleRate
    let sec = Int(total)
    if sec != lastEmittedSecond {
      lastEmittedSecond = sec
      onEvent?("duration", ["seconds": total])
    }

    // Rotate the chunk when it reaches the configured length.
    if Double(framesInChunk) >= chunkSeconds * fileSampleRate {
      closeCurrentChunk()
      try? openNextChunk()
    }
  }

  // MARK: - Chunk files

  private func settingsForChunk() -> [String: Any] {
    [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: fileSampleRate,
      AVNumberOfChannelsKey: fileChannels,
      AVEncoderBitRateKey: chunkBitRate,
    ]
  }

  private func openNextChunk() throws {
    guard let dir = recapDir else { throw RecorderError.notStarted }
    chunkIndex += 1
    framesInChunk = 0
    let name = String(format: "chunk_%04d.m4a", chunkIndex)
    let url = dir.appendingPathComponent(name)
    currentFile = try AVAudioFile(forWriting: url, settings: settingsForChunk())
  }

  private func closeCurrentChunk() {
    guard let file = currentFile else { return }
    let relativePath = "chunks/\(file.url.lastPathComponent)"
    let duration = Double(framesInChunk) / fileSampleRate
    let startOffset = accumulatedSeconds
    accumulatedSeconds += duration
    currentFile = nil

    let attrs = try? FileManager.default.attributesOfItem(atPath: file.url.path)
    let byteSize = (attrs?[.size] as? Int) ?? 0

    RecapStorage.appendToManifest(
      recapId: recapId,
      index: chunkIndex,
      relativePath: relativePath,
      startOffset: startOffset,
      duration: duration,
      byteSize: byteSize
    )
    onEvent?("chunkClosed", [
      "index": chunkIndex,
      "relativePath": relativePath,
      "startOffset": startOffset,
      "duration": duration,
      "byteSize": byteSize,
    ])
  }

  // MARK: - Interruptions (§7.2)

  private func registerInterruptionObservers() {
    let nc = NotificationCenter.default
    nc.addObserver(self, selector: #selector(handleInterruption(_:)),
                   name: AVAudioSession.interruptionNotification, object: nil)
    nc.addObserver(self, selector: #selector(handleRouteChange(_:)),
                   name: AVAudioSession.routeChangeNotification, object: nil)
    nc.addObserver(self, selector: #selector(handleMediaServicesReset(_:)),
                   name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
  }

  /// Phone call / Siri / alarm: auto-pause on `.began`; auto-resume on `.ended` only if the system
  /// says we should and it was the system (not the user) that paused us.
  @objc private func handleInterruption(_ note: Notification) {
    guard
      let info = note.userInfo,
      let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }

    switch type {
    case .began:
      guard state == .recording else { return }
      try? pause()
      pausedBySystem = true
      onEvent?("interrupted", ["reason": "interruption"])
    case .ended:
      guard pausedBySystem, state == .paused else { return }
      let opts = (info[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init)
      if opts?.contains(.shouldResume) == true {
        do { try resume() } catch {
          onEvent?("error", ["code": "recorder/resume-failed", "message": "\(error)"])
        }
      }
    @unknown default:
      break
    }
  }

  /// Headset/AirPods plugged or unplugged, or the category changed under us: the input format may
  /// differ, so rebuild the capture path. Recording continues on the new input without user action.
  @objc private func handleRouteChange(_ note: Notification) {
    guard
      let info = note.userInfo,
      let raw = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: raw)
    else { return }
    switch reason {
    case .oldDeviceUnavailable, .newDeviceAvailable, .categoryChange, .override:
      // Notifications arrive on an arbitrary thread; engine work is serialized on main.
      DispatchQueue.main.async { [weak self] in
        self?.restartCapture(reason: "routeChange")
      }
    default:
      break
    }
  }

  /// Media server crashed/reset: every audio object is invalid; rebuild the whole engine path.
  @objc private func handleMediaServicesReset(_ note: Notification) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.state == .recording || self.state == .paused else { return }
      let wasRecording = self.state == .recording
      self.state = .recording  // restartCapture requires .recording to do work
      if wasRecording {
        self.restartCapture(reason: "mediaServicesReset")
      } else {
        // Paused: just make sure the engine is sane for the eventual resume.
        self.audioEngine.stop()
        try? self.configureSession()
        self.state = .paused
      }
    }
  }
}

enum RecorderError: Error { case notStarted }
