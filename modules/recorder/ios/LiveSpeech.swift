import AVFoundation
import Foundation
import Speech

/// Real-time transcript while recording: the recorder's microphone buffers are fed to Apple's Speech
/// framework as they arrive, and the text is pushed to JS as `liveTranscript` events.
///
/// Display only — the saved transcript/recap still comes from the chunk pipeline (cloud models), so a
/// recognition hiccup here can never lose or degrade the recording.
///
/// Recognition requests are rotated (~50 s, or when Apple finalizes one) because a single request
/// is not meant to run for an hour: the finished segment's text is committed and a fresh request
/// continues. On-device recognition is required when the locale supports it (private, offline);
/// otherwise Apple's server recognition is used.
final class LiveSpeech {
  enum StartResult: String { case onDevice = "on-device", server, unsupported, denied }

  /// (committed text, in-progress text)
  var onText: ((String, String) -> Void)?

  private let queue = DispatchQueue(label: "lv.airecap.recorder.livespeech")
  private var recognizer: SFSpeechRecognizer?
  private var onDevice = false
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var requestStartedAt = Date()
  private var committed = ""
  private var partial = ""
  private var running = false
  private var lastEmit = Date.distantPast
  private static let rotateAfter: TimeInterval = 50

  static func authorize() async -> Bool {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: return true
    case .notDetermined: return await SpeechTranscription.requestAuthorization()
    default: return false
    }
  }

  /// Picks the recognizer for `localeId` (e.g. "lv-LV", "en-US", or a bare "de"). No silent fallback
  /// to another language: live text in the wrong language is worse than none.
  func start(localeId: String) async -> StartResult {
    guard await Self.authorize() else { return .denied }
    guard let rec = Self.recognizer(for: localeId), rec.isAvailable else { return .unsupported }
    return queue.sync { () -> StartResult in
      recognizer = rec
      onDevice = rec.supportsOnDeviceRecognition
      committed = ""
      partial = ""
      running = true
      beginRequest()
      return onDevice ? .onDevice : .server
    }
  }

  private static func recognizer(for localeId: String) -> SFSpeechRecognizer? {
    let wanted = localeId.replacingOccurrences(of: "_", with: "-")
    let supported = SFSpeechRecognizer.supportedLocales()
    if supported.contains(where: { $0.identifier.replacingOccurrences(of: "_", with: "-") == wanted }) {
      return SFSpeechRecognizer(locale: Locale(identifier: wanted))
    }
    // Bare language ("de") or unsupported region: first supported locale with that language,
    // preferring the device's region.
    let lang = String(wanted.split(separator: "-").first ?? "")
    let region = Locale.current.regionCode
    let matches = supported.filter { $0.languageCode == lang }
    let pick = matches.first(where: { $0.regionCode == region }) ?? matches.first
    guard let pick else { return nil }
    return SFSpeechRecognizer(locale: pick)
  }

  /// Called from the recorder's write queue for every microphone buffer.
  func append(_ buffer: AVAudioPCMBuffer) {
    queue.async { [weak self] in
      guard let self, self.running else { return }
      self.request?.append(buffer)
      if Date().timeIntervalSince(self.requestStartedAt) > Self.rotateAfter { self.rotate() }
    }
  }

  func stop() {
    queue.async { [weak self] in
      guard let self else { return }
      self.running = false
      self.request?.endAudio()
      self.task?.cancel()
      self.request = nil
      self.task = nil
    }
  }

  // MARK: - queue-confined

  private func beginRequest() {
    guard let recognizer else { return }
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    if onDevice { req.requiresOnDeviceRecognition = true }
    if #available(iOS 16.0, *) { req.addsPunctuation = true }
    request = req
    requestStartedAt = Date()
    partial = ""
    task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      guard let self else { return }
      self.queue.async {
        guard self.request === req else { return } // a rotated-out request reporting late
        if let result {
          self.partial = result.bestTranscription.formattedString
          if result.isFinal { self.rotate() } else { self.emit() }
        } else if error != nil, self.running {
          // Silence timeouts / transient errors: keep what we have and continue with a fresh request
          // (after a short pause, so a persistent error can't spin).
          self.queue.asyncAfter(deadline: .now() + 1) { if self.request === req, self.running { self.rotate() } }
        }
      }
    }
  }

  private func rotate() {
    let text = partial.trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.isEmpty { committed = committed.isEmpty ? text : committed + " " + text }
    partial = ""
    request?.endAudio()
    task?.finish()
    request = nil
    task = nil
    emit(force: true)
    if running { beginRequest() }
  }

  private func emit(force: Bool = false) {
    let now = Date()
    guard force || now.timeIntervalSince(lastEmit) > 0.25 else { return }
    lastEmit = now
    onText?(committed, partial)
  }
}
