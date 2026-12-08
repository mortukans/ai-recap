import SwiftUI
import WidgetKit

/// Static "Record" complication. WidgetKit accessory widgets on watchOS cannot run code on tap; the
/// `widgetURL` opens the watch app, which starts a recording immediately (see AIRecapWatchApp.onOpenURL).
/// Latvian when the watch language is Latvian, English otherwise (same rule as the watch app's `L`).
private enum WL {
  static var lv: Bool { Locale.current.language.languageCode?.identifier == "lv" }
  static var record: String { lv ? "Ierakstīt" : "Record" }
  static var tapToRecord: String { lv ? "Pieskaries, lai ierakstītu" : "Tap to record" }
  static var recordRecap: String { lv ? "Ierakstīt AI Recap" : "Record AI Recap" }
  static var description: String { lv ? "Sāc ierakstu ar vienu pieskārienu." : "Start a recording with one tap." }
}

/// Brand amber (#E9A24A), as in the watch app's WatchPalette.
private let amber = Color(red: 0.914, green: 0.635, blue: 0.290)

struct RecordEntry: TimelineEntry {
  let date: Date
}

struct RecordProvider: TimelineProvider {
  func placeholder(in context: Context) -> RecordEntry { RecordEntry(date: .now) }
  func getSnapshot(in context: Context, completion: @escaping (RecordEntry) -> Void) {
    completion(RecordEntry(date: .now))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<RecordEntry>) -> Void) {
    completion(Timeline(entries: [RecordEntry(date: .now)], policy: .never))
  }
}

struct RecordComplicationView: View {
  @Environment(\.widgetFamily) private var family
  var entry: RecordEntry

  var body: some View {
    Group {
      switch family {
      case .accessoryCorner:
        Image(systemName: "mic.fill")
          .font(.title3)
          .foregroundStyle(amber)
          .widgetAccentable()
          .widgetLabel { Text(WL.record) }
      case .accessoryRectangular:
        HStack(spacing: 8) {
          Image(systemName: "mic.fill").font(.title2).foregroundStyle(amber).widgetAccentable()
          VStack(alignment: .leading, spacing: 2) {
            Text("AI Recap").font(.headline)
            Text(WL.tapToRecord).font(.caption2).foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
        }
      case .accessoryInline:
        Label(WL.recordRecap, systemImage: "mic.fill")
      default: // .accessoryCircular
        ZStack {
          AccessoryWidgetBackground()
          Image(systemName: "mic.fill").font(.title2).foregroundStyle(amber).widgetAccentable()
        }
      }
    }
    .widgetURL(URL(string: "airecap-watch://record"))
    .containerBackground(for: .widget) { Color.clear }
  }
}

@main
struct RecordComplication: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "lv.airecap.record", provider: RecordProvider()) { entry in
      RecordComplicationView(entry: entry)
    }
    .configurationDisplayName(WL.record)
    .description(WL.description)
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
  }
}
