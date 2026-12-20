export type Message = Record<string, unknown>;
export function exact(m: Message, ...keys: string[]) {
  return Object.keys(m).length === keys.length && keys.every((k) => Object.hasOwn(m, k));
}

export function record(value: unknown): value is Message {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function point(value: unknown, xLimit = Infinity, yLimit = xLimit) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= xLimit &&
    Math.abs(value[1]) <= yLimit
  );
}

function geometry(p: Message, full: boolean) {
  const keys = ["phase", "status", "zone", "points", "snap"];
  if (full) {
    keys.push("center", "sideM", "hostReady", "seekerReady");
    if (
      !point(p.center, 90, 180) ||
      p.sideM !== 1609.344 ||
      typeof p.hostReady !== "boolean" ||
      typeof p.seekerReady !== "boolean"
    )
      return false;
  }
  if (
    !exact(p, ...keys) ||
    typeof p.snap !== "boolean" ||
    !["waiting", "playing", "paused"].includes(p.status as string)
  )
    return false;
  const { points, zone } = p;
  if (!Array.isArray(points) || !points.every((v) => point(v))) return false;
  if (points.length === 0) return p.phase === "chase" && zone === null;
  if (![128, 129, 161].includes(points.length)) return false;
  if (p.phase === "chase") return zone === null;
  return (
    p.phase === "endgame" &&
    record(zone) &&
    exact(zone, "center", "radiusM") &&
    point(zone.center, 804.672) &&
    typeof zone.radiusM === "number" &&
    Number.isFinite(zone.radiusM) &&
    zone.radiusM > 0
  );
}

function position(p: Message) {
  if (p.valid === false)
    return (
      exact(p, "valid", "reason") &&
      ["noFix", "stale", "inaccurate", "outside", "background"].includes(p.reason as string)
    );
  if (
    p.valid !== true ||
    !exact(p, "valid", "point", "accuracyM", "ageMs", "source") ||
    !point(p.point, 804.672)
  )
    return false;
  const { accuracyM, ageMs } = p;
  if (p.source === "manual") return accuracyM === 0 && ageMs === 0;
  return (
    p.source === "gps" &&
    typeof accuracyM === "number" &&
    accuracyM > 0 &&
    accuracyM <= 20 &&
    typeof ageMs === "number" &&
    ageMs >= 0 &&
    ageMs <= 3000
  );
}

export class Game {
  roundId = 1;
  next = { host: 1, seeker: 1 };

  accept(role: "host" | "seeker", m: Message) {
    if (!exact(m, "v", "type", "sessionId", "roundId", "seq", "payload")) return "invalidMessage";
    if ((m.type === "position") !== (role === "seeker")) return "unauthorized";
    if (m.roundId !== this.roundId + Number(m.type === "reset")) return "wrongRound";
    if (
      typeof m.seq !== "number" ||
      !Number.isSafeInteger(m.seq) ||
      m.seq < this.next[role] ||
      m.seq >= Number.MAX_SAFE_INTEGER
    )
      return "invalidSequence";
    const p = m.payload;
    if (!record(p)) return "invalidPayload";
    if (m.type === "position") {
      if (!position(p)) return "invalidPayload";
    } else {
      if (!geometry(p, m.type !== "outline")) return "invalidPayload";
      if (m.type === "reset") {
        if (
          p.phase !== "chase" ||
          p.status !== "waiting" ||
          !Array.isArray(p.points) ||
          p.points.length
        )
          return "invalidPayload";
        this.roundId++;
      }
    }
    this.next[role] = m.seq + 1;
  }
}
