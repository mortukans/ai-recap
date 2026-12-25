// Just enough of ExpoModulesCore to compile RecordingEngine.swift outside the app (see run.sh).
open class GenericException<Param>: Error {
  public let param: Param
  public init(_ param: Param) { self.param = param }
  open var reason: String { "" }
}
