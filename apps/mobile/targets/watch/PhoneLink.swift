import Combine
import Foundation
import WatchConnectivity
import WatchKit

/// Recorder state mirrored from the iPhone. `startedAt` lets the watch tick the timer locally.
struct RecorderSnapshot: Equatable {
  enum State: String { case idle, recording, paused, finishing }
  var state: State = .idle
  var startedAt: TimeInterval = 0
  var pausedElapsed: TimeInterval = 0
  /// Whether the iPhone app is in the foreground (only then can it begin recording).
  var phoneActive = false

  static func from(_ dict: [String: Any]) -> RecorderSnapshot {
    var s = RecorderSnapshot()
    s.state = State(rawValue: dict["state"] as? String ?? "idle") ?? .idle
    s.startedAt = dict["startedAt"] as? TimeInterval ?? 0
    s.pausedElapsed = dict["pausedElapsed"] as? TimeInterval ?? 0
    if let b = dict["phoneActive"] as? Bool {
      s.phoneActive = b
    } else if let n = dict["phoneActive"] as? Int {
      s.phoneActive = n == 1
    }
    return s
  }
}

/// What the watch UI drives: the phone's recorder (remote) or the watch's own recorder (local).
enum WatchMode: Equatable { case remote, local }

/// Watch-side controller. Decides per tap whether to drive the iPhone recorder (phone app in the
/// foreground: best mic) or to record on the watch itself (phone app backgrounded/closed: iOS
/// refuses to start capture there). Local recordings are shipped to the phone as files.
final class PhoneLink: NSObject, ObservableObject, WCSessionDelegate {
  static let shared = PhoneLink()

  @Published var snapshot = RecorderSnapshot()
  @Published var mode: WatchMode = .remote
  @Published var localState: RecorderSnapshot.State = .idle
  @Published var reachable = false
  @Published var uploading = false
  @Published var lastError: String?
  /// Live microphone level 0…1 — from the watch mic (local) or mirrored from the phone (remote).
  @Published var level: Double = 0
  /// Most recent recap on the phone (for the home card).
  @Published var lastRecap: LastRecap?
  /// Shown right after a recording was saved; auto-dismissed after 4 s.
  @Published var justSaved: SavedInfo?

  struct LastRecap: Equatable {
    var title: String
    var status: String
    var startedAt: TimeInterval

    var time: String {
      let f = DateFormatter()
      f.dateFormat = "HH:mm"
      return f.string(from: Date(timeIntervalSince1970: startedAt / 1000))
    }
    var processing: Bool { ["recorded", "transcribing", "transcribed", "summarizing", "waitingForNetwork"].contains(status) }
    var statusLabel: String {
      let lv = L.lv
      switch status {
      case "recorded", "waitingForNetwork": return lv ? "Gaida apstrādi" : "Waiting"
      case "transcribing": return lv ? "Transkribē" : "Transcribing"
      case "transcribed", "summarizing": return lv ? "Apkopo" : "Summarizing"
      case "ready": return lv ? "Gatavs" : "Ready"
      case "transcriptionFailed", "summaryFailed", "uploadFailed": return lv ? "Neizdevās" : "Failed"
      default: return status
      }
    }
  }

  struct SavedInfo: Equatable {
    var elapsed: TimeInterval
    var subtitle: String
  }

  private var pendingSaveElapsed: TimeInterval?

  private let recorder = WatchRecorder()
  private var localRecapId = ""

  private override init() {
    super.init()
    recorder.onLevel = { [weak self] l in
      DispatchQueue.main.async { self?.level = l }
    }
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    session.delegate = self
    session.activate()
  }

  // MARK: Unified UI state

  var displayState: RecorderSnapshot.State { mode == .local ? localState : snapshot.state }

  func elapsed(at date: Date) -> TimeInterval {
    if mode == .local {
      return localState == .idle ? 0 : recorder.elapsed
    }
    switch snapshot.state {
    case .recording: return max(0, date.timeIntervalSince1970 - snapshot.startedAt)
    case .paused: return snapshot.pausedElapsed
    default: return 0
    }
  }

  // MARK: Actions

  private func haptic(_ type: WKHapticType) {
    WKInterfaceDevice.current().play(type)
  }

  func start() {
    lastError = nil
    haptic(.start)
    let session = WCSession.default
    if snapshot.phoneActive && session.isReachable && snapshot.state == .idle {
      mode = .remote
      send("start")
    } else {
      startLocal()
    }
  }

  /// Set once WCSession activation has completed and the phone's last state has been applied.
  private var sessionActivated = false
  private var pendingComplicationStart = false

  /// Complication tap: start unless something is already running (never double-start or toggle).
  /// On a cold launch the phone's state isn't known yet, so wait for WCSession activation (max ~1.5 s)
  /// before deciding — otherwise a tap while the iPhone is already recording would start a second,
  /// local recording on the watch.
  func startIfIdle() {
    if sessionActivated || !WCSession.isSupported() {
      guard displayState == .idle else { return }
      start()
      return
    }
    guard !pendingComplicationStart else { return }
    pendingComplicationStart = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      self?.flushComplicationStart()
    }
  }

  private func flushComplicationStart() {
    guard pendingComplicationStart else { return }
    pendingComplicationStart = false
    guard displayState == .idle else { return }
    start()
  }

  func pause() {
    haptic(.click)
    if mode == .local { pauseLocal() } else { send("pause") }
  }

  func resume() {
    haptic(.click)
    if mode == .local { resumeLocal() } else { send("resume") }
  }

  func finish() {
    haptic(.stop)
    if mode == .local {
      finishLocal()
    } else {
      pendingSaveElapsed = elapsed(at: Date())
      send("finish")
    }
  }

  func dismissSaved() {
    justSaved = nil
  }

  private func showSaved(elapsed: TimeInterval, source: String) {
    let s = Int(elapsed)
    justSaved = SavedInfo(elapsed: elapsed, subtitle: String(format: "%02d:%02d · %@", s / 60, s % 60, source))
    haptic(.success)
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      if self?.justSaved?.elapsed == elapsed { self?.justSaved = nil }
    }
  }

  // MARK: Local (on-watch) recording

  private func startLocal() {
    mode = .local
    localRecapId = UUID().uuidString.lowercased()
    WatchRecorder.requestPermission { [weak self] granted in
      guard let self = self else { return }
      guard granted else {
        self.lastError = L.lv ? "Atļauj mikrofonu AI Recap pulkstenī" : "Allow microphone access for AI Recap on the watch"
        self.mode = .remote
        return
      }
      self.recorder.start(recapId: self.localRecapId) { error in
        if let error = error {
          self.lastError = (L.lv ? "Neizdevās ierakstīt: " : "Could not record: ") + error.localizedDescription
          self.mode = .remote
        } else {
          self.localState = .recording
        }
      }
    }
  }

  private func pauseLocal() {
    recorder.pause()
    localState = .paused
  }

  private func resumeLocal() {
    recorder.resume()
    localState = .recording
  }

  private func finishLocal() {
    guard let result = recorder.stop() else { return }
    uploading = true
    let meta: [String: Any] = [
      "type": "watchRecording",
      "recapId": localRecapId,
      "startedAt": result.startedAt.timeIntervalSince1970 * 1000,
      "duration": result.durationSeconds,
    ]
    // Queued transfer: delivered even if the iPhone app is closed (iOS wakes it in the background).
    WCSession.default.transferFile(result.url, metadata: meta)
    localState = .idle
    mode = .remote
    showSaved(elapsed: result.durationSeconds, source: "Apple Watch")
  }

  // MARK: Remote commands

  private func send(_ command: String) {
    let payload: [String: Any] = ["command": command, "sentAt": Date().timeIntervalSince1970]
    let session = WCSession.default
    if session.isReachable {
      session.sendMessage(payload, replyHandler: { [weak self] reply in
        DispatchQueue.main.async { self?.apply(reply) }
      }, errorHandler: { [weak self] error in
        DispatchQueue.main.async { self?.lastError = error.localizedDescription }
        session.transferUserInfo(payload)
      })
    } else {
      session.transferUserInfo(payload)
    }
  }

  private func apply(_ dict: [String: Any]) {
    if dict["state"] != nil {
      let previous = snapshot.state
      snapshot = RecorderSnapshot.from(dict)
      // Remote finish completed: the phone went back to idle after we asked it to stop.
      if previous != .idle, snapshot.state == .idle, let elapsed = pendingSaveElapsed {
        pendingSaveElapsed = nil
        showSaved(elapsed: elapsed, source: "iPhone")
      }
    }
    if let title = dict["lastTitle"] as? String, let status = dict["lastStatus"] as? String {
      let startedAt = (dict["lastStartedAt"] as? Double) ?? 0
      lastRecap = LastRecap(title: title, status: status, startedAt: startedAt)
    }
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    DispatchQueue.main.async {
      self.reachable = session.isReachable
      self.apply(session.receivedApplicationContext)
      self.uploading = !session.outstandingFileTransfers.isEmpty
      self.sessionActivated = true
      self.flushComplicationStart()
    }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    DispatchQueue.main.async { self.reachable = session.isReachable }
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    DispatchQueue.main.async { self.apply(applicationContext) }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    DispatchQueue.main.async {
      if let l = message["level"] as? Double, self.mode == .remote { self.level = l }
      self.apply(message)
    }
  }

  func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
    DispatchQueue.main.async {
      if error == nil {
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
      } else {
        self.lastError = L.lv ? "Pārsūtīšana uz iPhone neizdevās. Mēģina vēlreiz." : "Transfer to iPhone failed. Retrying."
        WCSession.default.transferFile(fileTransfer.file.fileURL, metadata: fileTransfer.file.metadata)
      }
      self.uploading = !session.outstandingFileTransfers.isEmpty
    }
  }
}
