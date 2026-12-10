import BackgroundTasks
import UIKit

/// Keeps the processing queue (transcription + recap generation) running after the user leaves the app,
/// on iOS 26+ (BGContinuedProcessingTask, WWDC25 "Finish tasks in the background"). The system shows its
/// own progress UI (Lock Screen / Dynamic Island) and the user can stop it there.
///
/// - JS says when work is pending (`update(active:)`) and how far it is (`setProgress`).
/// - The request is submitted as soon as work is pending, while the app is still in the foreground, and
///   kept until the queue drains. Submitting it at the moment the user leaves made iOS present the card
///   EXPANDED over the Home Screen (the "just started" presentation) until tapped away; started earlier,
///   that presentation happens while our app is in front (where iOS doesn't show it), so leaving the app
///   shows only the compact Dynamic Island. Leaving with no task yet (e.g. declined) still submits one. Each request gets its own identifier
///   (`<bundle id>.continued.<UUID>`, permitted by the `…continued.*` wildcard in Info.plist), so a late
///   launch can never be mistaken for a newer one and nothing is registered twice.
/// - The system expires tasks whose progress stalls; a recap is one long AI call with no intermediate
///   progress, so a timer creeps the bar forward between real updates (never reaching the end).
/// - Force-quit ends everything; the queue resumes on the next launch (resumable transcription).
/// - iOS < 26, or the system declining: nothing changes — the classic ~30 s background grace applies and
///   the queue resumes when the app is opened.
///
/// Main thread only.
final class ContinuedProcessing {
  static let shared = ContinuedProcessing()

  /// The system task started (true) or ended (false). Bridged to JS so the app's own processing
  /// Live Activity steps aside while the system card is showing.
  var onChange: ((Bool) -> Void)?

  private static let total: Int64 = 1000

  private var observing = false
  private var wanted = false
  /// The system or the user ended it: no new request until the app is opened again.
  private var spent = false
  private var title = "AI Recap"
  private var subtitle = ""
  private var fraction: Double = 0
  private var submitted: String?
  private var task: BGTask?
  private var ticker: Timer?

  func observe() {
    guard !observing else { return }
    observing = true
    let nc = NotificationCenter.default
    nc.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
    nc.addObserver(self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  /// Work pending (true) / queue drained (false). Title + subtitle are what the system card shows.
  func update(active: Bool, title: String, subtitle: String) {
    if !title.isEmpty { self.title = title }
    self.subtitle = subtitle
    if active == wanted {
      if active, #available(iOS 26.0, *), let running = task as? BGContinuedProcessingTask {
        running.updateTitle(self.title, subtitle: self.subtitle)
      }
      return
    }
    wanted = active
    if active {
      spent = false
      fraction = 0
      if UIApplication.shared.applicationState == .active { submit() }
    } else {
      finish(success: true)
    }
  }

  /// 0…1 overall progress of the current pass. Monotonic; the bar never moves backwards.
  func setProgress(_ value: Double) {
    fraction = max(fraction, min(1, max(0, value)))
    applyProgress()
  }

  @objc private func willResignActive() {
    if wanted { submit() }
  }

  @objc private func becameActive() {
    // Back in the app: keep the running task (it stays compact). If the user stopped it from the system
    // UI, or none was granted, request a fresh one now — in the foreground, so it starts collapsed later.
    spent = false
    if wanted { submit() }
  }

  private func submit() {
    guard #available(iOS 26.0, *), !spent, task == nil, submitted == nil,
      UIApplication.shared.applicationState != .background
    else { return }
    let identifier = "\(Bundle.main.bundleIdentifier ?? "lv.airecap.app").continued.\(UUID().uuidString)"
    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
      guard let self, let continued = task as? BGContinuedProcessingTask else {
        task.setTaskCompleted(success: false)
        return
      }
      self.started(continued)
    }
    guard registered else { return }
    let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: title, subtitle: subtitle)
    // Now or not at all: once the app is suspended, the queue resumes on the next launch anyway.
    request.strategy = .fail
    submitted = identifier
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      // The system declined (resources, settings): behave exactly as before this feature.
      if submitted == identifier { submitted = nil }
    }
  }

  @available(iOS 26.0, *)
  private func started(_ continued: BGContinuedProcessingTask) {
    guard wanted, continued.identifier == submitted else {
      continued.setTaskCompleted(success: false)
      return
    }
    submitted = nil
    task = continued
    continued.expirationHandler = { [weak self, weak continued] in
      DispatchQueue.main.async {
        guard let self, let continued, self.task === continued else { return }
        self.spent = true
        self.finish(success: false)
      }
    }
    continued.progress.totalUnitCount = Self.total
    applyProgress()
    ticker = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
      self?.creep()
    }
    onChange?(true)
  }

  private func applyProgress() {
    guard #available(iOS 26.0, *), let running = task as? BGContinuedProcessingTask else { return }
    let target = Int64(fraction * 950)
    if target > running.progress.completedUnitCount { running.progress.completedUnitCount = target }
  }

  private func creep() {
    guard #available(iOS 26.0, *), let running = task as? BGContinuedProcessingTask,
      running.progress.completedUnitCount < 990
    else { return }
    running.progress.completedUnitCount += 1
  }

  private func finish(success: Bool) {
    ticker?.invalidate()
    ticker = nil
    if let pending = submitted {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: pending)
      submitted = nil
    }
    guard let running = task else { return }
    task = nil
    if success, #available(iOS 26.0, *), let continued = running as? BGContinuedProcessingTask {
      continued.progress.completedUnitCount = Self.total
    }
    running.setTaskCompleted(success: success)
    onChange?(false)
  }
}
