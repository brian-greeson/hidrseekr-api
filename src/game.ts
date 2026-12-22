import { Islands } from "./islands.js";
import { HeadStart, waitingRadius } from "./head-start.js";
import { Scoring } from "./scoring.js";
import { Questions } from "./questions.js";
import { randomInt } from "node:crypto";
import { Detector, Engine, defaults, type Settings } from "./engine.js";
import { half, foot, distance, project, add, mul, full, type Point } from "./geometry.js";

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
type Role = "host" | "seeker";
const roles = ["host", "seeker"] as const;
function number(x: unknown, min: number, max: number): x is number {
  return typeof x === "number" && Number.isFinite(x) && x >= min && x <= max;
}
function tuning(s: unknown): s is Settings {
  if (!record(s) || !exact(s, ...Object.keys(defaults))) return false;
  const feet = (n: unknown, a: number, b: number) => number(n, a * foot - 1e-9, b * foot + 1e-9);
  return (
    typeof s.showHiderRoute === "boolean" &&
    typeof s.permanentQuestions === "boolean" &&
    typeof s.permanentShrink === "boolean" &&
    typeof s.requireNewGround === "boolean" &&
    feet(s.corridorWidth, 50, 500) &&
    feet(s.sensitivity, 2, 60) &&
    number(s.delay, 0, 5) &&
    feet(s.initialClosing, 2, 200) &&
    feet(s.finalClosing, 2, 200) &&
    Number(s.initialClosing) >= Number(s.finalClosing) &&
    number(s.recession, 1, 50) &&
    feet(s.trigger, 25, 1000) &&
    feet(s.endClosing, 10, 500) &&
    feet(s.endExpansion, 5, 500) &&
    number(s.endDelay, 0, 30)
  );
}
const freshMs = 3000;
const outdatedMs = 15000;

class Player {
  holding = false;
  outdated = false;
  // Only a usable fix can start or extend the grace period.
  missed(reason: string) {
    if (this.ready && this.source === "GPS") this.holding = true;
    else this.invalidate(reason);
  }
  pending: Point | undefined;
  source = "GPS";
  issue: string | null = "noFix";
  detector = new Detector();
  captured = -Infinity;
  sampleAt = -Infinity;
  accuracy = 0;
  invalidate(reason: string) {
    this.holding = this.outdated = false;
    this.pending = undefined;
    this.issue = reason;
    this.detector = new Detector();
  }
  get ready() {
    return !this.issue;
  }
}
export class Game {
  roundId = 1;
  headStartMinutes = 5;
  private durationLocked = false;
  headStart?: HeadStart;
  private get tooFar() {
    return this.headStartMinutes > 0 && this.status === "waiting" && this.ready &&
      this.engine.separation > waitingRadius;
  }
  readonly scoring = new Scoring();
  private lastScore = -1;
  get board() { return this.scoring.board(this.questions.elapsedMs); }
  questions = new Questions();
  find?: { id: string; status: "pending" | "confirmed" | "rejected" };
  get canFind() {
    return !this.headStart && this.status === "playing" && !!this.engine.zone && this.find?.status !== "pending";
  }
  private clockAt = 0;
  private lastQuestions = "";
  private lastClock = "";
  private lastBlocked = false;
  private lastHostSeq = 0;
  private lastPreview: boolean | undefined;
  private advance(ms: number, speed?: number) {
    const q = this.questions;
    if (this.headStart) {
      const used = this.headStart.advance(Math.max(0, ms - this.clockAt));
      q.elapsedMs += used;
      this.clockAt += used;
      if (speed) this.engine.freeTravel(used / 1000, speed);
      if (!this.headStart.finished) return;
      delete this.headStart;
      this.engine.resume(this.clockAt / 1000);
      this.engine.check();
      q.sync(this.engine);
    }
    // At the deadline finish the previous movement interval first. Contact can
    // cancel an open question before expiry. Charge only the remaining interval.
    const untilDue = q.dueMs - q.elapsedMs;
    if (untilDue > 0 && ms - this.clockAt >= untilDue) {
      this.clockAt += untilDue;
      this.engine.advance(this.clockAt / 1000, speed);
      q.elapsedMs = q.dueMs;
      q.sync(this.engine);
    }
    q.elapsedMs += Math.max(0, ms - this.clockAt);
    this.clockAt = ms;
    q.sync(this.engine);
    this.engine.advance(ms / 1000, speed);
    q.sync(this.engine);
  }
  next = { host: 1, seeker: 1 };
  engine = new Engine(randomInt(10000));
  players = { host: new Player(), seeker: new Player() };
  center: Point = [45.527, -122.626];
  private chooseCenter = true;
  speed = 4;
  status: "waiting" | "playing" | "paused" | "complete" = "waiting";
  private held = false;
  private stopAt = Infinity;
  private lastFrame = -Infinity;
  private sequence = 0;
  private previous = "";
  private geometry = "";
  private markers = "";
  private seekerMarker: Point | undefined;
  private routeIndex = 0;
  private sentEnd: Point | undefined;
  private get ready() {
    return this.players.host.ready && this.players.seeker.ready;
  }
  get close() {
    return (
      this.status === "waiting" &&
      this.ready &&
      this.headStartMinutes === 0 &&
      this.engine.separation <= this.engine.settings.trigger
    );
  }
  private get reason() {
    if (this.held) return "hostPaused";
    if (!this.players.host.ready) return "hostUnavailable";
    if (!this.players.seeker.ready) return "seekerUnavailable";
    return null;
  }
  interrupt(role: Role) {
    // The other phone can keep reporting live positions during a reconnect.
    if (this.players[role].source === "GPS") this.players[role].missed("noFix");
    if (this.status === "playing") return;
    for (const p of Object.values(this.players)) {
      if (p.source !== "GPS") p.invalidate("noFix");
    }
    this.pauseIfNeeded();
  }
  private pauseIfNeeded() {
    if (this.ready || this.status !== "playing") return;
    this.status = "paused";
    this.stopAt = Infinity;
  }
  private play(now: number) {
    const g = this.engine;
    this.status = "playing";
    this.clockAt = now;
    g.resume(now / 1000);
    g.gps = this.players.host.source === "GPS";
    // Restore both current positions before checking proximity. Never sweep a gap.
    const { host, seeker } = this.players;
    if (seeker.pending) g.seeker = seeker.pending;
    if (this.headStart) {
      if (host.pending) g.host = host.pending;
      this.headStart.locate(g.seeker);
    } else if (host.pending) g.move(true, host.pending, true);
    host.pending = seeker.pending = undefined;
    if (!this.headStart) g.check();
  }
  tick(now: number) {
    if (this.status === "complete") return;
    for (const r of roles) {
      const p = this.players[r];
      if (!p.ready || p.source !== "GPS") continue;
      const age = now - p.sampleAt;
      if (age > freshMs) p.holding = true;
      if (age > outdatedMs) {
        if (this.status === "waiting") p.invalidate("stale");
        else p.outdated = true;
      }
      if (r === "host" && p.holding) this.engine.stop();
    }
    this.pauseIfNeeded();
    if (this.status !== "playing") return;
    const g = this.engine;
    if (now >= this.stopAt) {
      this.advance(this.stopAt);
      g.stop();
      this.stopAt = Infinity;
    }
    this.advance(now, this.players.host.source === "Auto" ? this.speed : undefined);
  }
  accept(role: Role, m: Message, now: number, transit = 0) {
    if (!exact(m, "type", "sessionId", "roundId", "seq", "payload") || !record(m.payload))
      return "invalidMessage";
    if (m.roundId !== this.roundId) return "wrongRound";
    if (
      !number(m.seq, this.next[role], Number.MAX_SAFE_INTEGER - 1) ||
      !Number.isSafeInteger(m.seq)
    )
      return "invalidSequence";
    this.tick(now);
    const error = this.input(role, m.payload, now, transit);
    if (error) return error;
    this.next[role] = m.seq + 1;
    if (m.payload.action === "nextRound") {
      this.scoring.round++;
      // Sequence numbers and movement sources belong to phones, not roles.
      this.next = { host: this.next.seeker, seeker: this.next.host };
      this.players = { host: this.players.seeker, seeker: this.players.host };
      if (this.players.seeker.source === "Auto") this.players.seeker.source = "Manual";
      this.reset();
    }
    this.pauseIfNeeded();
    if (this.status === "paused" && !this.held && this.ready) this.play(now);
    this.questions.sync(this.engine);
    return;
  }
  private reset() {
    this.scoring.reset();
    delete this.headStart;
    delete this.find;
    this.questions = new Questions();
    this.roundId++;
    this.status = "waiting";
    this.held = false;
    this.stopAt = Infinity;
    const previous = this.engine;
    this.engine = new Engine(randomInt(10000), previous.settings);
    if (previous.islands)
      this.engine.islands = new Islands(previous.islands.rules, this.engine.seed);
    if (previous.hide) this.engine.hide = previous.hide;
    for (const role of roles) {
      const old = this.players[role];
      const p = (this.players[role] = new Player());
      p.source = old.source;
      p.captured = old.captured;
      // Reset the round, never the phone's availability. A suspended or
      // recently disconnected simulator must reaffirm its source first.
      if (p.source !== "GPS" || old.issue === "background") p.issue = old.issue;
    }
  }
  private position(role: Role, point: Point, now: number, stop: boolean) {
    const p = this.players[role],
      g = this.engine;
    const continuous = this.status === "playing" && p.ready;
    const jump = p.holding;
    p.holding = p.outdated = false;
    p.issue = null;
    if (continuous && this.headStart) {
      g[role] = point;
      if (role === "seeker") this.headStart.locate(point);
    } else if (continuous) {
      g.move(role === "host", point, jump);
      if (role === "host") {
        if (stop) g.stop();
        this.stopAt = p.source === "Manual" && !stop ? now + 350 : Infinity;
      }
    } else {
      if (this.status === "paused") p.pending = point;
      else g[role] = point;
    }
  }
  private input(role: Role, p: Message, now: number, transit: number) {
    const player = this.players[role],
      g = this.engine;
    const fields = (...keys: string[]) => exact(p, "action", ...keys);
    const bad = "invalidPayload";
    if (this.status === "complete") {
      if (p.action === "endGame" && fields())
        return this.scoring.player(role) === 1 ? undefined : "unauthorized";
      return p.action === "nextRound" && fields() ? undefined : "wrongRound";
    }
    switch (p.action) {
      case "confirmFind":
      case "rejectFind":
        if (
          role !== "host" ||
          !fields("findId") ||
          this.find?.status !== "pending" ||
          p.findId !== this.find.id
        )
          return bad;
        if (p.action === "confirmFind") {
          this.scoring.confirm(this.questions.elapsedMs, now);
          this.find.status = "confirmed";
          this.status = "complete";
          this.questions = new Questions();
          g.overdue = false;
        } else {
          this.scoring.release();
          this.find.status = "rejected";
        }
        return;
      case "ask":
        if (
          this.headStart ||
          this.find?.status === "pending" ||
          role !== "seeker" ||
          this.status !== "playing" ||
          p.phase !== g.phase ||
          typeof p.card !== "string" ||
          !(p.card === "direction" ? fields("card", "phase", "axis") : fields("card", "phase")) ||
          !this.questions.ask(p.card, p.axis, g.zone ? 5 : g.hide?.minutes[p.card])
        )
          return bad;
        return;
      case "submit":
      case "cantAnswer":
        if (
          role !== "host" ||
          this.status !== "playing" ||
          !fields("questionId") ||
          typeof p.questionId !== "string" ||
          !this.questions.answer(g, p.questionId, p.action, now)
        )
          return bad;
        return;
      case "invalid":
        if (
          !fields("reason") ||
          typeof p.reason !== "string" ||
          !["stale", "outside", "noFix", "background", "inaccurate"].includes(p.reason)
        )
          return bad;
        if (p.reason === "outside" || p.reason === "background") player.invalidate(p.reason);
        else player.missed(p.reason);
        return;
      case "source": {
        if (
          !fields("source") ||
          !(p.source === "GPS" || p.source === "Manual" || (p.source === "Auto" && role === "host"))
        )
          return bad;
        if (role === "host") {
          g.stop();
          g.gps = p.source === "GPS";
          this.stopAt = Infinity;
        }
        player.source = p.source;
        player.invalidate("noFix");
        if (player.source !== "GPS") player.issue = null;
        return;
      }
      case "manual":
        if (
          player.source !== "Manual" ||
          !fields("point", "ended") ||
          !point(p.point, half + 1e-9) ||
          typeof p.ended !== "boolean"
        )
          return bad;
        this.position(role, p.point as Point, now, p.ended);
        return;
      case "gps": {
        if (
          player.source !== "GPS" ||
          !fields(
            "coordinate",
            "accuracyM",
            "capturedMs",
            "ageMs",
            ...("speedMps" in p ? ["speedMps"] : []),
          ) ||
          !point(p.coordinate, 85, 180) ||
          !number(p.capturedMs, 0, Number.MAX_SAFE_INTEGER) ||
          !number(p.ageMs, 0, Number.MAX_SAFE_INTEGER) ||
          !number(p.accuracyM, 0, Number.MAX_VALUE) ||
          p.accuracyM === 0 ||
          ("speedMps" in p && !number(p.speedMps, 0, Number.MAX_VALUE))
        )
          return bad;
        if (p.capturedMs <= player.captured) return "oldFix";
        player.captured = p.capturedMs;
        const age = p.ageMs + transit;
        if (age > freshMs || p.accuracyM > 20) {
          player.missed(age > freshMs ? "stale" : "inaccurate");
          return;
        }
        const coordinate = p.coordinate as Point;
        if (this.chooseCenter && role === "host" && this.status === "waiting") {
          this.center = coordinate.map((x) => Math.round(x * 100) / 100) as Point;
          this.chooseCenter = false;
          const other = this.players.seeker;
          if (other.source === "GPS") other.invalidate("noFix");
        }
        const local = project(this.center, coordinate);
        if (!point(local, half)) {
          player.invalidate("outside");
          return;
        }
        if (player.holding) player.detector = new Detector();
        const estimate = player.detector.accept(
          local,
          p.capturedMs / 1000,
          p.accuracyM,
          p.speedMps as number | undefined,
          !!g.hide && !g.zone && !this.headStart && role === "host",
        );
        if (!estimate) return "oldFix";
        player.sampleAt = now - age;
        player.accuracy = p.accuracyM;
        this.position(role, estimate.point, now, estimate.stopped);
        return;
      }
    }
    if (role !== "host") return "unauthorized";
    switch (p.action) {
      case "area":
        if (!fields("center") || !point(p.center, 85, 180) || this.status !== "waiting") return bad;
        this.chooseCenter = false;
        this.center = p.center as Point;
        this.reset();
        return;
      case "tune":
        if (g.hide) return bad;
        if (!fields("settings") || !record(p.settings)) return bad;
        const settings = { permanentQuestions: true, permanentShrink: true, ...p.settings };
        if (!tuning(settings)) return bad;
        if (!settings.permanentQuestions && g.settings.permanentQuestions) {
          for (const answer of this.questions.history) if (answer.center) answer.permanent = false;
          this.questions.sent = 0;
        }
        g.tune(settings, this.status === "playing" && !this.headStart);
        return;
      case "speed":
        if (!fields("speed") || !number(p.speed, 0, 10)) return bad;
        this.speed = p.speed;
        return;
      case "phase":
        if (g.hide) return bad;
        if (
          this.headStart ||
          this.find?.status === "pending" ||
          !fields("mode") ||
          this.status !== "playing" ||
          !(p.mode === "Auto" || p.mode === "Chase" || p.mode === "Endgame")
        )
          return bad;
        g.select(p.mode);
        return;
      case "headStart":
        if (this.durationLocked || this.status !== "waiting" || this.scoring.player(role) !== 1)
          return "unauthorized";
        if (!fields("minutes") || !number(p.minutes, 0, Number.MAX_SAFE_INTEGER / 60000) ||
            !Number.isInteger(p.minutes)) return bad;
        this.headStartMinutes = p.minutes;
        return;
      case "start":
        if (!fields() || this.status !== "waiting" || !this.ready) return "notReady";
        if (this.close) return "tooClose";
        if (this.tooFar) return "tooFar";
        this.durationLocked = true;
        if (this.headStartMinutes) this.headStart = new HeadStart([...g.seeker], this.headStartMinutes * 60000);
        this.chooseCenter = false;
        this.scoring.start(now);
        this.play(now);
        return;
      case "pause":
        if (!fields() || this.status !== "playing") return "notPlaying";
        this.held = true;
        this.status = "paused";
        this.stopAt = Infinity;
        return;
      case "continue":
        if (!fields() || !this.held || !this.ready) return "notReady";
        this.held = false;
        return;
      case "reset":
        if (!fields()) return bad;
        this.reset();
        return;
      default:
        return bad;
    }
  }
  private common() {
    const g = this.engine;
    return {
      center: this.center,
      sideM: half * 2,
      ...(g.hide && { hide: g.hide }),
      headStartMinutes: this.headStartMinutes,
      headStart: this.headStart?.state,
      waitingCircle: this.status === "waiting" && this.headStartMinutes && this.players.seeker.ready
        ? { center: g.seeker, radiusM: waitingRadius } : undefined,
      tooFar: this.tooFar,
      permanentQuestions: g.settings.permanentQuestions,
      status: this.status,
      phase: g.phase,
      zone: g.zone ? { center: g.zone, radiusM: g.limit } : null,
      ...(this.players.host.outdated && { hostOutdated: true }),
      ...(this.players.seeker.outdated && { seekerOutdated: true }),
      ...(this.players.host.holding && { hostHolding: true }),
      ...(this.players.seeker.holding && { seekerHolding: true }),
      hostReady: this.players.host.ready,
      seekerReady: this.players.seeker.ready,
      reason: this.reason,
    };
  }
  detail(now: number) {
    const player = (role: Role) => {
      const p = this.players[role];
      return {
        point: p.pending ?? this.engine[role],
        source: p.source,
        issue: p.issue,
        valid: p.ready,
        ageMs:
          p.source === "GPS" && Number.isFinite(p.sampleAt) ? Math.max(0, now - p.sampleAt) : null,
        accuracyM: p.source === "GPS" ? p.accuracy : null,
      };
    };
    return {
      state: {
        ...this.common(),
        points: this.engine.points,
        islandMask: this.engine.activeIslands?.mask,
      },
      host: player("host"),
      seeker: player("seeker"),
      distanceM: this.ready ? distance(player("host").point, player("seeker").point) : null,
      triggerM: this.engine.limit,
    };
  }
  publish(now: number, sessionId: string, send: (role: Role, m: Message) => void, force = false) {
    const g = this.engine;
    const common = this.common();
    const q = this.questions;
    const questions = q.state();
    const hide = g.hide && !g.zone && !this.headStart &&
      (this.status === "playing" || this.status === "paused");
    const secondsLeft = Math.max(0, Math.ceil((g.moveMs - 1e-6) / 1000));
    const clock = hide
      ? { seconds: secondsLeft, moving: this.status === "playing" && g.moving && !g.freeMove }
      : undefined;
    const clockKey = JSON.stringify(clock ?? null);
    const clockChanged = clockKey !== this.lastClock;
    this.lastClock = clockKey;
    const board = this.board;
    const seconds = board.players.find((p) => p.id === board.hider)!.seconds;
    const scoreChanged = seconds !== this.lastScore;
    this.lastScore = seconds;
    const questionKey = JSON.stringify(questions);
    const questionChanged = questionKey !== this.lastQuestions;
    this.lastQuestions = questionKey;
    const control = JSON.stringify([
      this.roundId,
      common,
      this.find,
      g.outside,
      g.mode,
      g.settings,
      this.speed,
      this.close,
      ...roles.map((r) => [this.players[r].source, this.players[r].issue]),
    ]);
    const transition = force || control !== this.previous;
    const key =
      g.radius >= full
        ? "full"
        : g.zone && !g.outside && g.radius === g.limit
          ? JSON.stringify([g.zone, g.limit])
          : JSON.stringify([
              g.radius,
              !g.zone && g.fixedOutline.length ? null : g.host,
              g.limit,
              g.zone,
            ]);
    const markers = JSON.stringify([g.host, g.seeker]);
    const preview = q.preview(g);
    const publishMap =
      transition ||
      scoreChanged ||
      clockChanged ||
      questionChanged ||
      (now - this.lastFrame >= 250 && (key !== this.geometry || markers !== this.markers));
    // A crossing can change the answer between map frames. Notify the hider
    // immediately without advancing either player's normal map update schedule.
    // A rejected drag needs a private correction even when the outline and
    // accepted marker did not change between drag events.
    const correction =
      g.blocked !== this.lastBlocked || (g.blocked && this.next.host !== this.lastHostSeq);
    if (publishMap || preview !== this.lastPreview || correction) {
      this.lastBlocked = g.blocked;
      this.lastHostSeq = this.next.host;
      this.lastPreview = preview;
      const points = publishMap && (transition || key !== this.geometry) ? g.points : undefined;
      const islandMask = points && g.islands && (!g.zone || transition)
        ? g.activeIslands?.compressedMask ?? "" : undefined;
      const seekerChanged = !this.seekerMarker || distance(this.seekerMarker, g.seeker) > 0;
      if (publishMap) {
        this.previous = control;
        this.lastFrame = now;
        this.geometry = key;
        this.markers = markers;
        this.seekerMarker = g.seeker;
      }
      const seq = ++this.sequence;
      for (const role of roles) {
        if (
          role === "seeker" &&
          (!publishMap ||
            (!scoreChanged && !questionChanged && !points && !seekerChanged &&
              !(clockChanged && g.hide?.share)))
        )
          continue;
        const player = this.players[role];
        // Never spread engine state into a player message.
        const payload = {
          ...common,
          canEditDuration: !this.durationLocked && this.scoring.player(role) === 1,
          score: { ...board, me: this.scoring.player(role) },
          ...(this.find && { find: this.find }),
          questions,
          ...(clock && role === "host" && { moveClock: clock }),
          ...(clock && role === "seeker" && g.hide?.share && { moveClock: { seconds: secondsLeft } }),
          ...(q.result && (!g.zone || q.misses === 4) && {
            hideResult: {
              id: q.result.id,
              kind: q.result.kind,
              misses: q.misses,
              ...(role === "host" && { awardMs: q.result.awardMs }),
            },
          }),
          accepted: this.next[role] - 1,
          points,
          ...(islandMask !== undefined && { islandMask }),
          fixedOutline: g.zone && transition && !g.islands ? g.fixedOutline : undefined,
          snap: transition || (!g.zone && g.settings.permanentShrink),
          own: g[role],
          source: player.source,
          issue: player.issue,
        };
        send(role, {
          type: "state",
          role,
          sessionId,
          roundId: this.roundId,
          seq,
          payload:
            role === "seeker"
              ? payload
              : {
                  ...payload,
                  blocked: g.blocked,
                  preview,
                  seeker: g.seeker,
                  settings: g.settings,
                  mode: g.mode,
                  speed: this.speed,
                  tooClose: this.close,
                },
        });
      }
    }
    // Keep answers off frequent map frames, replay in bounded batches on resync.
    if (force) q.sent = 0;
    if (q.sent < q.history.length) {
      const answers = q.history.slice(q.sent, q.sent + 32);
      for (const role of roles)
        send(role, { type: "answers", sessionId, roundId: this.roundId, index: q.sent, answers });
      q.sent += answers.length;
    }
    if (force || !g.settings.showHiderRoute || !g.trail.segments.length) {
      this.routeIndex = 0;
      this.sentEnd = undefined;
    }
    if (!g.settings.showHiderRoute || !g.trail.segments.length) return;
    // The last straight segment can grow. Replace it in place on the host.
    const segments = g.trail.segments;
    const last = segments.at(-1)!;
    const end = add(last.start, mul(last.dir, last.len));
    if (
      this.routeIndex === segments.length &&
      this.sentEnd?.[0] === end[0] &&
      this.sentEnd[1] === end[1]
    )
      return;
    if (!transition && now !== this.lastFrame && this.routeIndex === segments.length) return;
    const index = Math.max(0, this.routeIndex - 1);
    const route = segments
      .slice(index, index + 100)
      .map((s) => [s.start, add(s.start, mul(s.dir, s.len))]);
    send("host", { type: "route", sessionId, roundId: this.roundId, index, route });
    this.routeIndex = index + route.length;
    this.sentEnd = end;
  }
}
