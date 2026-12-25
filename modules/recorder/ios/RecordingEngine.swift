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
  /// Serializes pause / resume / finish (module queue) with rebuilds from route changes (main).
  private let lifecycle = NSRecursiveLock()
  /// The session claim start() succeeded with — needed again after a media-services reset wipes the category.
  private var activeClaim: Claim = .takeOver
  /// The engine was torn down and not (fully) rebuilt: resume() must rebuild it, never just restart it —
  /// an engine without a tap "runs" but records nothing.
  private var captureBroken = false
  /// Newest restart request; retries of an older one stop when a newer route change arrives.
  private var restartGeneration = 0
  /// Writing audio failed (iPhone storage full): keep trying to open a new chunk while the mic runs.
  private var storageFailing = false
  private var nextReopenAt = Date.distantPast
  private static let reopenInterval: TimeInterval = 2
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
    self.captureBroken = false
    self.storageFailing = false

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
    activeClaim = claim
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
    lifecycle.lock(); defer { lifecycle.unlock() }
    guard state == .recording else { return }
    pausedBySystem = false
    audioEngine.pause()
    writeQueue.sync { closeCurrentChunk(); storageFailing = false; closeLive(emit: true) }
    state = .paused
  }

  func resume() throws {
    lifecycle.lock(); defer { lifecycle.unlock() }
    guard state == .paused else { return }
    // After a phone call the session may have been deactivated by the system.
    try AVAudioSession.sharedInstance().setActive(true)
    // The input can change while paused (a call, AirPods connected or removed). The old engine and its tap
    // are bound to the old input, so then — or when the engine won't restart — rebuild instead.
    let inputChanged = abs(AVAudioSession.sharedInstance().sampleRate - fileSampleRate) > 1
    if captureBroken || inputChanged {
      try rebuildCapture()
    } else {
      try writeQueue.sync { try openNextChunk() }
      do { try audioEngine.start() } catch { try rebuildCapture() }
    }
    state = .recording
    pausedBySystem = false
    onEvent?("resumed", [:])
  }

  /// Fresh engine + tap + chunk on the current input. The chunk that was open is closed first, so no
  /// finished audio is ever lost. On failure `captureBroken` stays set and nothing is left half-open.
  private func rebuildCapture() throws {
    captureBroken = true
    audioEngine.inputNode.removeTap(onBus: 0)
    audioEngine.stop()
    writeQueue.sync { closeCurrentChunk(); storageFailing = false }
    let session = AVAudioSession.sharedInstance()
    if session.category != .playAndRecord && session.category != .record {
      try configureSession(activeClaim) // a media-services reset puts the category back to playback-only
    } else {
      try session.setActive(true)
    }
    audioEngine = AVAudioEngine()
    do {
      try installTap()
      try writeQueue.sync { try openNextChunk() }
      audioEngine.prepare()
      try audioEngine.start()
    } catch {
      writeQueue.sync { closeCurrentChunk() }
      throw error
    }
    captureBroken = false
  }

  /// Rebuild the capture path when the input hardware changed (AirPods connected/disconnected, media
  /// services reset, engine stopped by the system). The new input often needs a moment, so a failed
  /// rebuild is retried for a few seconds before the recording is reported as paused.
  private func restartCapture(reason: String) {
    lifecycle.lock(); defer { lifecycle.unlock() }
    restartGeneration += 1
    attemptRestart(reason: reason, generation: restartGeneration, attempt: 0)
  }

  private static let restartDelays: [TimeInterval] = [0.3, 0.7, 1.5]

  private func attemptRestart(reason: String, generation: Int, attempt: Int) {
    lifecycle.lock(); defer { lifecycle.unlock() }
    guard state == .recording, generation == restartGeneration else { return }
    do {
      try rebuildCapture()
      onEvent?("resumed", ["reason": reason])
    } catch {
      if attempt < Self.restartDelays.count {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.restartDelays[attempt]) { [weak self] in
          self?.attemptRestart(reason: reason, generation: generation, attempt: attempt + 1)
        }
        return
      }
      state = .paused
      onEvent?("interrupted", ["reason": reason])
      onEvent?("error", ["code": "recorder/route-restart-failed", "message": "\(error)"])
    }
  }

  func finish() throws -> RecordResult {
    lifecycle.lock(); defer { lifecycle.unlock() }
    liveSpeech?.stop()
    liveSpeech = nil
    writeQueue.sync { liveSegmentsOn = false; closeLive(emit: false); streamOn = false; streamBuffer.removeAll() }
    state = .finishing
    audioEngine.inputNode.removeTap(onBus: 0)
    audioEngine.stop()
    writeQueue.sync { closeCurrentChunk(); storageFailing = false }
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
    guard buffer.frameLength > 0 else { return }
    if currentFile == nil { reopenAfterStorageFailure() }
    guard let file = currentFile else { return }
    do {
      try file.write(from: buffer)
    } catch {
      // Keep what this chunk already holds, then keep trying with a new one (see storageFailed).
      closeCurrentChunk()
      storageFailed(error)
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
      do { try openNextChunk() } catch { storageFailed(error) }
    }
  }

  /// A chunk could not be opened or written — in practice: the iPhone's storage is full. Tell JS, and keep
  /// the microphone running: as soon as space is freed the recording continues by itself.
  private func storageFailed(_ error: Error) {
    storageFailing = true
    nextReopenAt = Date().addingTimeInterval(Self.reopenInterval)
    onEvent?("error", ["code": "recorder/storage", "message": "\(error)"])
  }

  private func reopenAfterStorageFailure() {
    guard storageFailing, Date() >= nextReopenAt else { return }
    do {
      try openNextChunk()
    } catch {
      storageFailed(error)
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
    let name = String(format: "chunk_%04d.m4a", chunkIndex + 1)
    let url = dir.appendingPathComponent(name)
    currentFile = try AVAudioFile(forWriting: url, settings: settingsForChunk())
    chunkIndex += 1 // only for a chunk that exists
    storageFailing = false
    framesInChunk = 0
  }

  private func closeCurrentChunk() {
    guard let file = currentFile else { return }
    if framesInChunk == 0 { // nothing was recorded into it (e.g. paused right after a route change)
      let url = file.url
      currentFile = nil
      chunkIndex -= 1
      try? FileManager.default.removeItem(at: url)
      return
    }
    let relativePath = "chunks/\(file.url.lastPathComponent)"
    let duration = Double(framesInChunk) / fileSampleRate
    let startOffset = accumulatedSeconds
    accumulatedSeconds += duration
    framesInChunk = 0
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
    nc.addObserver(self, selector: #selector(handleEngineConfigurationChange(_:)),
                   name: .AVAudioEngineConfigurationChange, object: nil)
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
        resumeAfterInterruption(attempt: 0)
      }
    @unknown default:
      break
    }
  }

  /// Right after a call the audio system can still be busy for a moment; one failed attempt used to leave
  /// the recording paused for good.
  private func resumeAfterInterruption(attempt: Int) {
    guard pausedBySystem, state == .paused else { return }
    do { try resume() } catch {
      if attempt < Self.restartDelays.count {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.restartDelays[attempt]) { [weak self] in
          self?.resumeAfterInterruption(attempt: attempt + 1)
        }
        return
      }
      onEvent?("error", ["code": "recorder/resume-failed", "message": "\(error)"])
    }
  }

  /// iOS stops the engine by itself when the input's configuration changes, sometimes without a route
  /// change we act on. Left alone, the screen says "Recording" while nothing is recorded.
  @objc private func handleEngineConfigurationChange(_ note: Notification) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      guard let self, self.state == .recording, !self.audioEngine.isRunning else { return }
      self.restartCapture(reason: "engineStopped")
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
      guard let self else { return }
      if self.state == .recording {
        self.restartCapture(reason: "mediaServicesReset")
      } else if self.state == .paused {
        self.captureBroken = true // every audio object is invalid now: resume() builds new ones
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
