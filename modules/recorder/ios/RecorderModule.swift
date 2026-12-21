import AVFoundation
import ExpoModulesCore
import UIKit

/// Expo module bridge for the chunked background recorder.
/// Registered as "AiRecapRecorder" (see expo-module.config.json).
/// See AI_RECAP_TECHNICAL_ARCHITECTURE.md §7.2.
public class RecorderModule: Module {
  private let engine = RecordingEngine()
  /// Background time held while a recording is finished from outside the app (see finish).
  private var finishTask: UIBackgroundTaskIdentifier = .invalid
  private let finishLock = NSLock()

  /// Called from the module queue (finish) and main (timer / expiration) — guarded by finishLock.
  private func holdFinishTime() {
    finishLock.lock()
    defer { finishLock.unlock() }
    guard finishTask == .invalid else { return }
    finishTask = UIApplication.shared.beginBackgroundTask(withName: "ai-recap-finish") { [weak self] in
      self?.releaseFinishTime()
    }
    // Long enough for JS to persist the recap and start its processing pass (which holds its own time).
    DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
      self?.releaseFinishTime()
    }
  }

  private func releaseFinishTime() {
    finishLock.lock()
    let task = finishTask
    finishTask = .invalid
    finishLock.unlock()
    if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
  }

  /// Extra background time for finishing transcription after the app is sent to the background.
  private var bgTask: UIBackgroundTaskIdentifier = .invalid

  public func definition() -> ModuleDefinition {
    Name("AiRecapRecorder")

    Events("duration", "chunkClosed", "interrupted", "resumed", "error", "level", "watchCommand", "watchRecordingReceived", "continuedProcessing", "liveTranscript", "liveSegment", "liveAudio")

    OnCreate {
      self.engine.onEvent = { [weak self] name, payload in
        self?.sendEvent(name, payload)
        if name == "level", let level = payload["level"] as? Double {
          WatchBridge.shared.publishLevel(level) // mirrored to the watch while it remote-controls us
        }
      }
      // Apple Watch remote control: commands arrive here and are forwarded to JS.
      WatchBridge.shared.onCommand = { [weak self] command in
        self?.sendEvent("watchCommand", ["command": command])
      }
      WatchBridge.shared.onWatchRecording = { [weak self] payload in
        self?.sendEvent("watchRecordingReceived", payload)
      }
      WatchBridge.shared.activate()
      // iOS 26+: processing keeps running after the user leaves the app (system progress card).
      DispatchQueue.main.async {
        ContinuedProcessing.shared.onChange = { [weak self] running in
          self?.sendEvent("continuedProcessing", ["running": running])
        }
        ContinuedProcessing.shared.observe()
      }
    }

    /// Work pending in the processing queue (true) or drained (false); title/subtitle are shown on the
    /// system progress card. No-op below iOS 26 (the classic background task still applies).
    AsyncFunction("setBackgroundProcessing") { (active: Bool, title: String, subtitle: String) in
      ContinuedProcessing.shared.update(active: active, title: title, subtitle: subtitle)
    }.runOnQueue(.main)

    /// Overall progress 0…1 of the current processing pass (monotonic).
    AsyncFunction("setBackgroundProgress") { (fraction: Double) in
      ContinuedProcessing.shared.setProgress(fraction)
    }.runOnQueue(.main)

    /// Mirror recorder state (+ whether the app is foregrounded) to the watch.
    AsyncFunction("setWatchState") { (state: String, startedAt: Double, pausedElapsed: Double, phoneActive: Bool) in
      WatchBridge.shared.publish(state: state, startedAt: startedAt, pausedElapsed: pausedElapsed, phoneActive: phoneActive)
    }

    /// Share formatted text (HTML → NSAttributedString) through the system share sheet so Apple Notes,
    /// Mail and Messages paste headings, lists and checkboxes instead of raw Markdown.
    AsyncFunction("shareRichText") { (html: String, plain: String, promise: Promise) in
      guard let data = html.data(using: .utf8),
            let attributed = try? NSAttributedString(
              data: data,
              options: [.documentType: NSAttributedString.DocumentType.html, .characterEncoding: String.Encoding.utf8.rawValue],
              documentAttributes: nil
            ),
            let controller = self.appContext?.utilities?.currentViewController()
      else {
        promise.reject("ERR_SHARE", "Could not prepare rich text")
        return
      }
      let sheet = UIActivityViewController(activityItems: [RichTextItem(attributed: attributed, plain: plain)], applicationActivities: nil)
      sheet.completionWithItemsHandler = { _, _, _, _ in promise.resolve(nil) }
      if let pop = sheet.popoverPresentationController {
        pop.sourceView = controller.view
        pop.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.maxY - 40, width: 1, height: 1)
      }
      controller.present(sheet, animated: true)
    }.runOnQueue(.main)

    /// Latest recap (title / status / start ms) for the watch home card.
    AsyncFunction("setWatchLastRecap") { (title: String, status: String, startedAt: Double) in
      WatchBridge.shared.publishLastRecap(title: title, status: status, startedAt: startedAt)
    }

    OnDestroy {
      self.engine.teardown()
    }

    AsyncFunction("requestPermission") { () -> Bool in
      return await RecordingEngine.requestPermission()
    }

    AsyncFunction("getPermissionStatus") { () -> String in
      return RecordingEngine.permissionStatus()
    }

    /// Resolves "" on a clean start, or a content-free summary of failed attempts before one succeeded
    /// (JS reports it for diagnosis). Rejects with RecorderStartException when every attempt failed.
    AsyncFunction("start") { (recapId: String, chunkSeconds: Double, sampleRate: Double, bitRate: Double) -> String in
      return try self.engine.start(recapId: recapId, chunkSeconds: chunkSeconds, sampleRate: sampleRate, bitRate: bitRate)
    }

    AsyncFunction("pause") {
      try self.engine.pause()
    }

    /// Real-time transcript while recording (call after start). Resolves "on-device" | "server" |
    /// "unsupported" | "denied"; text arrives as `liveTranscript` events { committed, partial }.
    AsyncFunction("startLiveTranscript") { (locale: String) -> String in
      self.engine.liveSpeech?.stop()
      let live = LiveSpeech()
      live.onText = { [weak self] committed, partial in
        self?.sendEvent("liveTranscript", ["committed": committed, "partial": partial])
      }
      let result = await live.start(localeId: locale)
      if result == .onDevice || result == .server { self.engine.liveSpeech = live }
      return result.rawValue
    }

    AsyncFunction("stopLiveTranscript") {
      self.engine.liveSpeech?.stop()
      self.engine.liveSpeech = nil
      self.engine.setLiveSegments(false)
      self.engine.setLiveStream(false)
    }

    /// Streaming live text: emit `liveAudio` { pcm: base64 PCM16 16 kHz mono, ~250 ms } while recording.
    AsyncFunction("setLiveStream") { (on: Bool) in
      self.engine.setLiveStream(on)
    }

    /// Cloud live text: emit short `liveSegment` files (cut at pauses) while recording.
    AsyncFunction("setLiveSegments") { (on: Bool) in
      self.engine.setLiveSegments(on)
    }

    AsyncFunction("resume") {
      try self.engine.resume()
    }

    AsyncFunction("finish") { () -> [String: Any] in
      // Finishing from the Dynamic Island / Lock Screen happens while the app is in the background, kept
      // alive only by the active recording. engine.finish() deactivates the audio session, after which iOS
      // suspends the app within moments — before JS has saved the recap (status, duration, chunks) or
      // queued it for processing. That left a half-finished recording (gone on reopen) and a frozen,
      // black app on return. Hold explicit background time across the finish; JS's processing pass takes
      // over with its own background task. beginBackgroundTask is thread-safe.
      self.holdFinishTime()
      let result = try self.engine.finish()
      return ["durationSeconds": result.durationSeconds, "chunkCount": result.chunkCount]
    }

    AsyncFunction("addMarker") { (label: String?) in
      self.engine.addMarker(label: label)
    }

    AsyncFunction("transcribeFile") { (uri: String, locale: String) -> String in
      guard let url = URL(string: uri) else { return "" }
      return try await SpeechTranscription.transcribeFile(url: url, localeId: locale)
    }

    /// Split a long audio file into ≤ maxSeconds .m4a parts next to it. Returns [] when no split is needed.
    AsyncFunction("splitAudioFile") { (uri: String, maxSeconds: Double) -> [[String: Any]] in
      guard let url = URL(string: uri) else { return [] }
      let parts = try await AudioSplitter.split(url: url, maxSeconds: maxSeconds)
      return parts.map {
        ["uri": $0.url.absoluteString, "fileName": $0.url.lastPathComponent, "duration": $0.duration, "byteSize": $0.byteSize]
      }
    }

    /// Ask iOS for extra time so transcription keeps running after the app is backgrounded. iOS grants
    /// a finite window (tens of seconds to a few minutes); combined with resumable transcription, work
    /// continues while the user is away and resumes cleanly next time. Idempotent.
    AsyncFunction("beginBackgroundTask") { () in
      DispatchQueue.main.async {
        guard self.bgTask == .invalid else { return }
        self.bgTask = UIApplication.shared.beginBackgroundTask(withName: "ai-recap-processing") { [weak self] in
          // Expiration handler: iOS is reclaiming the time — release it (progress is already cached).
          guard let self else { return }
          if self.bgTask != .invalid {
            UIApplication.shared.endBackgroundTask(self.bgTask)
            self.bgTask = .invalid
          }
        }
      }
    }

    /// Release the background time once processing is idle (or on foreground). Idempotent.
    AsyncFunction("endBackgroundTask") { () in
      DispatchQueue.main.async {
        guard self.bgTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(self.bgTask)
        self.bgTask = .invalid
      }
    }
  }
}

/// Activity item that offers rich text to apps that take it (Notes, Mail) and plain text to the rest.
final class RichTextItem: NSObject, UIActivityItemSource {
  private let attributed: NSAttributedString
  private let plain: String

  init(attributed: NSAttributedString, plain: String) {
    self.attributed = attributed
    self.plain = plain
  }

  /// The placeholder's type decides which representation apps are offered: an attributed string lets
  /// Notes / Mail / Pages request rich text; text-only targets (Messages, Notion, Copy) get Markdown.
  func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
    return attributed
  }

  func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
    let raw = (activityType?.rawValue ?? "").lowercased()
    let richTargets = ["mobilenotes", "notes", "mobilemail", "mail", "pages", "textedit", "print"]
    if richTargets.contains(where: { raw.contains($0) }) {
      return attributed
    }
    return plain
  }

  func activityViewController(_ activityViewController: UIActivityViewController, dataTypeIdentifierForActivityType activityType: UIActivity.ActivityType?) -> String {
    let raw = (activityType?.rawValue ?? "").lowercased()
    return raw.contains("notes") || raw.contains("mail") ? "public.rtf" : "public.plain-text"
  }

  func activityViewController(_ activityViewController: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?) -> String {
    return plain.split(separator: "\n").first.map(String.init) ?? "AI Recap"
  }
}
