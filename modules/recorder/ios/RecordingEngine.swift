import AVFoundation
import ExpoModulesCore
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

  /// Replaced with a fresh instance on every start and route rebuild (see beginCapture).
  private var audioEngine = AVAudioEngine()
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
  /// Real-time transcript (optional, display only) fed from the same microphone buffers.
  var liveSpeech: LiveSpeech?

  // Cloud live text (languages Apple can't recognize live, e.g. Latvian): short segments cut at natural
  // pauses, written next to the chunks as live_*.m4a, announced as `liveSegment` and deleted by JS.
  private var liveSegmentsOn = false
  private var liveFile: AVAudioFile?
  private var liveFrames: AVAudioFrameCount = 0
  private var liveIndex = 0
  private static let liveMinSeconds = 3.0
  private static let liveMaxSeconds = 9.0
  private static let livePauseLevel = 0.32

  // Streaming live text (ElevenLabs Scribe realtime via our relay): microphone → PCM16 16 kHz mono,
  // emitted as base64 `liveAudio` packets of ~250 ms.
  private var streamOn = false
  private var streamConverter: AVAudioConverter?
  private var streamFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
  private var streamBuffer = Data()
  private static let streamPacketBytes = 8000 // 250 ms of 16 kHz PCM16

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

  /// How one start attempt claims the audio system (see start()'s ladder).
  ///
  /// No rung asks for a Bluetooth *microphone* (`.allowBluetooth` = HFP). Requesting it switches a
  /// connected car or headset from music (A2DP) into hands-free "call" mode, which takes a second or two —
  /// the input isn't ready meanwhile and start() failed ("couldn't start recording" in the car while music
  /// played; fine out of the car). HFP is also phone-call quality and only hears the wearer/driver, while
  /// a meeting recorder wants the room: we record with the iPhone microphone (or a wired/USB mic, which
  /// iOS picks automatically) and leave Bluetooth to output only (`.allowBluetoothA2DP`, no mode switch).
  enum Claim: String {
    /// Exclusive `.playAndRecord` — takes over like Voice Memos: other apps' playback (music, podcasts,
    /// video) is interrupted and resumes when we finish (`notifyOthersOnDeactivation`).
    case takeOver
    /// Exclusive, iPhone microphone explicitly preferred — in case another input route misbehaves.
    case builtInMic
    /// Mixable `.playAndRecord` — coexists with a session that won't yield (iOS Screen Recording/ReplayKit).
    case coexist
    /// Mixable `.record` — the lightest session that still captures the mic. Last resort.
    case minimal
  }

  private func configureSession(_ claim: Claim) throws {
    let session = AVAudioSession.sharedInstance()
    switch claim {
    case .takeOver:
      try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothA2DP, .defaultToSpeaker])
    case .builtInMic:
      try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothA2DP, .defaultToSpeaker])
    case .coexist:
      try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetoothA2DP, .defaultToSpeaker])
    case .minimal:
      try session.setCategory(.record, mode: .default, options: [.mixWithOthers])
    }
    try session.setActive(true)
    if claim == .builtInMic, let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
      try session.setPreferredInput(mic)
    } else {
      try? session.setPreferredInput(nil) // let iOS pick again (clears an earlier built-in-only rung)
    }
    if !observersRegistered {
      registerInterruptionObservers()
      observersRegistered = true
    }
  }

  /// (Re)install the input tap using the input node's *current* format. Called on start and after any
  /// route change / media-services reset, since the hardware format can change underneath us. Throws
  /// (instead of AVFoundation raising an uncatchable exception) when the input has no usable format.
  private func installTap() throws {
    let input = audioEngine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw RecorderError.inputUnavailable }
    self.tapFormat = format
    self.fileSampleRate = format.sampleRate
    self.fileChannels = format.channelCount
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
      self?.writeQueue.async { self?.appendBuffer(buffer) }
    }
  }

  /// Compact, content-free description of the audio route for diagnostics (port types only — never port
  /// names, which can contain people's device names).
  private func routeSummary() -> String {
    let s = AVAudioSession.sharedInstance()
    let ins = s.currentRoute.inputs.map { $0.portType.rawValue }.joined(separator: "+")
    let outs = s.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: "+")
    return "in=\(ins.isEmpty ? "none" : ins) out=\(outs) otherAudio=\(s.isOtherAudioPlaying) category=\(s.category.rawValue)"
  }

  private static func describe(_ error: Error) -> String {
    let ns = error as NSError
    return "\(ns.domain) \(ns.code)"
  }

  // MARK: - Lifecycle

  /// Starts capture. Returns "" on a clean first attempt, or a content-free summary of the attempts that
  /// failed before one succeeded (reported by JS for diagnosis). Throws when every attempt failed.
  @discardableResult
  func start(recapId: String, chunkSeconds: Double, sampleRate: Double, bitRate: Double) throws -> String {
    guard state == .idle else { return "" }
    self.recapId = recapId
    self.chunkSeconds = max(5, chunkSeconds)
    self.chunkBitRate = bitRate > 0 ? Int(bitRate) : 64000
    self.chunkIndex = 0
    self.accumulatedSeconds = 0
    self.lastEmittedSecond = -1

    // Retry ladder — pressing Record should just work, so we claim the audio system progressively harder
    // instead of giving up. Every rung after the first fully resets the stack (fresh engine, session
    // deactivated) and waits a little: back-to-back deactivate/activate is itself a common failure.
    //   1–2) take over (exclusive; pauses other apps' audio)       — the normal case
    //   3)   take over, iPhone microphone explicitly preferred    — another input route misbehaving
    //   4)   coexist (mixable)                                     — iOS Screen Recording / ReplayKit
    //   5)   minimal mixable `.record`                             — last resort
    let attempts: [(claim: Claim, settle: TimeInterval)] = [
      (.takeOver, 0), (.takeOver, 0.3), (.builtInMic, 0.5), (.coexist, 0.5), (.minimal, 0.8),
    ]
    var failures: [String] = []
    for (i, attempt) in attempts.enumerated() {
      do {
        if i > 0 {
          resetAudioStack()
          self.chunkIndex = 0
          self.accumulatedSeconds = 0
          Thread.sleep(forTimeInterval: attempt.settle) // start() runs off the main thread: no UI jank
        }
        try beginCapture(attempt.claim)
        return failures.isEmpty ? "" : "recovered on \(attempt.claim.rawValue) after: \(failures.joined(separator: "; ")) [\(routeSummary())]"
      } catch {
        failures.append("\(attempt.claim.rawValue)=\(Self.describe(error))")
      }
    }
    let route = routeSummary()
    resetAudioStack()
    // Every rung failed — JS shows the friendly message (matched by "AVAudioEngine") and reports this.
    throw RecorderStartException("\(failures.joined(separator: "; ")) [\(route)]")
  }

  private func beginCapture(_ claim: Claim) throws {
    try configureSession(claim)
    self.recapDir = try RecapStorage.chunkDirectory(for: recapId)

    // A fresh engine for every start: an AVAudioEngine binds its input node to the route/format it first
    // saw. Reusing one created earlier (at app launch, before a Bluetooth device connected or after our own
    // playback switched the session to playback-only) is the classic cause of intermittent start failures.
    audioEngine = AVAudioEngine()

    // Read the input format only after the session is active; each chunk file is opened in that
    // format, so the tap must be installed before the first chunk is opened.
    try installTap()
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
    writeQueue.sync { closeCurrentChunk(); closeLive(emit: true) }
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
      // New hardware/format → a fresh engine bound to the current route (see beginCapture).
      audioEngine = AVAudioEngine()
      try installTap()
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
    liveSpeech?.stop()
    liveSpeech = nil
    writeQueue.sync { liveSegmentsOn = false; closeLive(emit: false); streamOn = false; streamBuffer.removeAll() }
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
    liveSpeech?.append(buffer)
    let lvl = level(of: buffer)
    appendLive(buffer, level: lvl)
    appendStream(buffer)
    onEvent?("level", ["level": lvl])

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

  // MARK: - Live audio stream (writeQueue)

  func setLiveStream(_ on: Bool) {
    writeQueue.async { [weak self] in
      guard let self else { return }
      self.streamOn = on
      self.streamConverter = nil
      self.streamBuffer.removeAll(keepingCapacity: true)
    }
  }

  private func appendStream(_ buffer: AVAudioPCMBuffer) {
    guard streamOn else { return }
    if streamConverter == nil || streamConverter?.inputFormat != buffer.format {
      streamConverter = AVAudioConverter(from: buffer.format, to: streamFormat)
    }
    guard let conv = streamConverter else { return }
    let ratio = streamFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: streamFormat, frameCapacity: capacity) else { return }
    var fed = false
    var err: NSError?
    conv.convert(to: out, error: &err) { _, status in
      if fed { status.pointee = .noDataNow; return nil }
      fed = true
      status.pointee = .haveData
      return buffer
    }
    guard err == nil, out.frameLength > 0, let ch = out.int16ChannelData else { return }
    streamBuffer.append(UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
    while streamBuffer.count >= Self.streamPacketBytes {
      let packet = streamBuffer.prefix(Self.streamPacketBytes)
      streamBuffer.removeFirst(Self.streamPacketBytes)
      onEvent?("liveAudio", ["pcm": Data(packet).base64EncodedString()])
    }
  }

  // MARK: - Live segments (writeQueue)

  func setLiveSegments(_ on: Bool) {
    writeQueue.async { [weak self] in
      guard let self else { return }
      self.liveSegmentsOn = on
      if !on { self.closeLive(emit: false) }
    }
  }

  private func appendLive(_ buffer: AVAudioPCMBuffer, level: Double) {
    guard liveSegmentsOn, let dir = recapDir else { return }
    if liveFile == nil {
      liveIndex += 1
      liveFrames = 0
      let url = dir.appendingPathComponent(String(format: "live_%05d.m4a", liveIndex))
      liveFile = try? AVAudioFile(forWriting: url, settings: settingsForChunk())
    }
    guard let file = liveFile else { return }
    do { try file.write(from: buffer) } catch { closeLive(emit: false); return }
    liveFrames += buffer.frameLength
    let secs = Double(liveFrames) / fileSampleRate
    if (secs >= Self.liveMinSeconds && level < Self.livePauseLevel) || secs >= Self.liveMaxSeconds {
      closeLive(emit: true)
    }
  }

  private func closeLive(emit: Bool) {
    guard let file = liveFile else { return }
    let url = file.url
    let duration = Double(liveFrames) / fileSampleRate
    liveFile = nil // finalizes the file
    liveFrames = 0
    if emit && duration >= 0.6 {
      onEvent?("liveSegment", ["uri": url.absoluteString, "index": liveIndex, "duration": duration])
    } else {
      try? FileManager.default.removeItem(at: url)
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
        // Paused: every audio object is invalid now — build a fresh engine + tap for the eventual resume.
        self.audioEngine.stop()
        try? self.configureSession(.takeOver)
        self.audioEngine = AVAudioEngine()
        try? self.installTap()
        self.state = .paused
      }
    }
  }
}

enum RecorderError: Error {
  case notStarted
  /// The input node reports no usable format (no microphone route right now).
  case inputUnavailable
}

/// Every start attempt failed. The message names AVAudioEngine so JS shows the friendly "couldn't start"
/// text; the attempt codes + route summary (content-free) are reported for diagnosis.
final class RecorderStartException: GenericException<String> {
  override var reason: String {
    "AVAudioEngine could not start after all attempts: \(param)"
  }
}
