// Compile with the offline Swift engine. See docs/RELAY.md.
import Foundation

@main struct Reference {
  static func main() throws {
    var rows = [[String: Any]]()
    var g = GameEngine()
    func sample(_ time: Double, _ op: String, _ p: Point = .zero) {
      switch op {
      case "reset":
        g = GameEngine(at: time)
        g.state.hider = .zero
        g.state.seekers = Point(200, 0)
        g.resume(at: time)
      case "recover":
        g.resume(at: time)
        g.move(false, p, at: time, jump: true)
      case "tune":
        g.advance(to: time)
        g.settings.trigger = p.x
        g.settings.corridorWidth = p.y
      case "stop":
        g.advance(to: time)
        g.stop()
      case "tick": g.advance(to: time)
      case "auto": g.advance(to: time, mph: p.x)
      default: g.move(op == "host", p, at: time)
      }
      let s = g.state
      func xy(_ p: Point) -> [Double] { [p.x, p.y] }
      rows.append([
        "time": time, "op": op, "input": xy(p), "radius": s.radius,
        "zone": s.zoneCenter.map(xy) ?? [], "phase": s.phase.rawValue.lowercased(),
        "host": xy(s.hider), "seeker": xy(s.seekers), "points": s.publicPoints.map(xy),
      ])
    }
    sample(0, "reset")
    sample(9, "tick")
    sample(10, "host", Point(20, 0))
    sample(11, "host", Point(10, 0))
    sample(12, "stop")
    sample(13, "host", Point(0, 0))
    sample(14, "tick")
    sample(15, "tune", Point(80, 11))
    sample(16, "seeker", Point(80, 0))
    sample(17, "host", Point(10, 0))
    sample(17.5, "tick")
    sample(18, "host", Point(80.5, 0))
    sample(19, "host", Point(90, 0))
    sample(20, "host", Point(79, 0))
    sample(21, "stop")
    sample(22, "tick")
    sample(23, "reset")
    sample(24, "host", Point(400, 0))
    sample(25, "reset")
    sample(26, "seeker", Point(-200, 0))
    sample(27, "reset")
    sample(28, "tick")
    sample(39, "recover", Point(-200, 0))
    sample(42, "auto", Point(4, 0))
    sample(43, "recover", Point(0, 0))
    var detector = MovementDetector()
    let gps = [0.0, 1, 5, 10, 10, 10, 11, 12].enumerated().map { i, x -> [Double] in
      let t = Double(i)
      let speed = i < 4 ? 1.0 : 0
      let a = detector.accept(
        Fix(point: Point(x, 0), timestamp: t, accuracy: 3, speed: speed), now: t)!
      return [t, x, speed, a.point.x, a.stopped ? 1 : 0]
    }
    let data = try JSONSerialization.data(
      withJSONObject: [
        "seed": 800, "steps": rows, "gps": gps,
        "settings": try JSONSerialization.jsonObject(with: JSONEncoder().encode(GameSettings())),
      ], options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
  }
}
