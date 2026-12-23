import { returnDistance } from "./return.js";
import { Islands } from "./islands.js";
import { HeadStart, waitingRadius } from "./head-start.js";
import { Scoring } from "./scoring.js";
import { Questions } from "./questions.js";
import { randomInt } from "node:crypto";
import { Detector, Engine } from "./engine.js";
import type { HideRules } from "./hide.js";
import { half, distance, project, full, type Point } from "./geometry.js";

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
const freshMs = 3000;
const outdatedMs = 15000;

export class Player {
  disconnected = false;
  holding = false;
  outdated = false;
  // Only a usable fix can start or extend the grace period.
  missed(reason: string) {
    if (this.ready && this.source === "GPS") this.holding = true;
    else this.invalidate(reason);
  }
  source = "GPS";
  issue: string | null = "noFix";
  detector = new Detector();
  captured = -Infinity;
  sampleAt = -Infinity;
  accuracy = 0;
  invalidate(reason: string) {
    this.holding = this.outdated = false;
    this.issue = reason;
    this.detector = new Detector();
  }
  get ready() {
    return !this.issue;
  }
}
export class Game {
  requireReceipt = false;
  durable = false;
  returnUntil = 0;
  private lastReturn = 0;
  private interruptedGrace = false;
  private chargeFrom = 0;
  private freeUntil = 0;
  private releasedAt = 0;
  private reconnect(role: Role, point: Point, now: number) {
    const player = this.players[role],
      g = this.engine;
    player.disconnected = false;
    if (role !== "host" || this.status !== "playing" || this.headStart) return;
    if (!this.interruptedGrace) {
      const d = returnDistance(g, point);
      this.returnUntil = d > 0 && Number.isFinite(d) ? now + (d / 2.2352) * 1000 : 0;
      this.lastReturn = this.returnUntil;
    }
    this.interruptedGrace = false;
    g.returning = this.returnUntil > now;
  }
  // Each batch carries raw fixes and the phone's moving intervals. Uploaded
  // samples are never passed through the live proximity/crossing detector.
  private track(role: Role, p: Message, now: number) {
    const bad = "invalidPayload";
    const player = this.players[role],
      g = this.engine;
    if (
      player.source !== "GPS" ||
      !player.disconnected ||
      !Array.isArray(p.samples) ||
      !p.samples.length ||
      p.samples.length > 96 ||
      !number(p.sentMs, 0, Number.MAX_SAFE_INTEGER) ||
      typeof p.final !== "boolean"
    )
      return bad;
    const fixes: { point: Point; at: number; captured: number; moving: number }[] = [];
    let previous = -Infinity;
    for (const v of p.samples) {
      if (
        !record(v) ||
        !point(v.coordinate, 85, 180) ||
        !number(v.accuracy, 0.001, 20) ||
        !number(v.captured, 0, p.sentMs + 1000) ||
        v.captured <= previous ||
        !number(v.moving, 0, 3000)
      )
        return bad;
      previous = v.captured;
      if (v.captured <= player.captured) continue;
      fixes.push({
        point: project(this.center, v.coordinate as Point),
        at: now + Math.min(0, v.captured - p.sentMs),
        captured: v.captured,
        moving: v.moving,
      });
    }
    if (
      p.movingMs !== undefined &&
      (!number(p.movingMs, 0, 288000) ||
        Math.abs(p.movingMs - p.samples.reduce((sum, v) => sum + v.moving, 0)) > 0.01)
    )
      return bad;
    if (p.shrinkMs !== undefined && !number(p.shrinkMs, 0, Number.MAX_SAFE_INTEGER)) return bad;
    for (const fix of fixes) {
      if (role === "host" && this.status === "playing" && !this.headStart) {
        const start = Math.max(
          this.chargeFrom,
          this.releasedAt,
          this.freeUntil,
          fix.at - fix.moving,
          fix.at - (fix.captured - player.captured),
        );
        const grace = this.interruptedGrace ? this.lastReturn : 0;
        g.spend(Math.max(0, fix.at - Math.max(start, grace)));
        this.chargeFrom = Math.max(this.chargeFrom, fix.at);
        if (this.interruptedGrace && fix.at <= this.lastReturn && g.allowed(fix.point)) {
          this.returnUntil = this.lastReturn = 0;
          g.returning = false;
        }
      }
      player.captured = fix.captured;
    }
    const last = fixes.at(-1);
    if (p.final && last && now - last.at <= freshMs) {
      player.detector = new Detector();
      player.sampleAt = last.at;
      this.position(role, last.point, now, true);
    }
    return;
  }

  roundId = 1;
  headStartMinutes = 5;
  private durationLocked = false;
  headStart?: HeadStart;
  private get tooFar() {
    return (
      this.headStartMinutes > 0 &&
      this.status === "waiting" &&
      this.ready &&
      this.engine.separation > waitingRadius
    );
  }
  readonly scoring = new Scoring();
  private lastScore = -1;
  get board() {
    return this.scoring.board(this.questions.elapsedMs);
  }
  questions = new Questions();
  find?: { id: string; status: "pending" | "confirmed" | "rejected" };
  get canFind() {
    return (
      !this.headStart &&
      this.status === "playing" &&
      !!this.engine.zone &&
      this.find?.status !== "pending"
    );
  }
  private clockAt = 0;
  private lastQuestions = "";
  private lastClock = "";
  private lastBlocked = false;
  private lastHostSeq = 0;
  private lastPreview: boolean | undefined;
  private advance(ms: number, speed?: number) {
    const q = this.questions;
    if (this.engine.moving && !this.players.host.holding && !this.players.host.disconnected)
      this.chargeFrom = Math.max(this.chargeFrom, ms);
    if (this.headStart) {
      const used = this.headStart.advance(Math.max(0, ms - this.clockAt));
      q.elapsedMs += used;
      this.clockAt += used;
      if (speed) this.engine.freeTravel(used / 1000, speed);
      if (!this.headStart.finished) return;
      delete this.headStart;
      this.releasedAt = this.clockAt;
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
  engine: Engine;
  constructor(rules: HideRules) {
    this.engine = new Engine(randomInt(10000), rules);
  }
  players = { host: new Player(), seeker: new Player() };
  center: Point = [45.527, -122.626];
  private chooseCenter = true;
  speed = 4;
  status: "waiting" | "playing" | "complete" = "waiting";
  private stopAt = Infinity;
  private lastFrame = -Infinity;
  private sequence = 0;
  private previous = "";
  private geometry = "";
  private markers = "";
  private seekerMarker: Point | undefined;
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
    if (!this.players.host.ready) return "hostUnavailable";
    if (!this.players.seeker.ready) return "seekerUnavailable";
    return null;
  }
  interrupt(role: Role) {
    // The other phone can keep reporting live positions during a reconnect.
    const player = this.players[role];
    if (player.source === "GPS") {
      if (!player.disconnected && role === "host") {
        this.engine.stop();
        this.chargeFrom = Math.max(player.sampleAt, this.chargeFrom);
        this.interruptedGrace = this.returnUntil > this.clockAt;
        const q = this.questions;
        this.freeUntil =
          q.open && !q.pending ? this.clockAt + Math.max(0, q.dueMs - q.elapsedMs) : 0;
      }
      player.disconnected = true;
      player.missed("noFix");
    }
    if (this.status === "playing") return;
    for (const p of Object.values(this.players)) {
      if (p.source !== "GPS") p.invalidate("noFix");
    }
  }
  private play(now: number) {
    const g = this.engine;
    this.status = "playing";
    this.clockAt = now;
    g.resume(now / 1000);
    g.gps = this.players.host.source === "GPS";
    this.releasedAt = now;
    this.headStart?.locate(g.seeker);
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
    if (this.status !== "playing") return;
    const g = this.engine;
    if (!this.players.host.ready) g.stop();
    if (this.returnUntil && now >= this.returnUntil) {
      this.returnUntil = 0;
      g.returning = false;
      g.stop();
      if (!g.allowed(g.host)) g.blocked = true;
    }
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

    this.questions.sync(this.engine);
    return;
  }
  private reset() {
    this.returnUntil = this.lastReturn = this.chargeFrom = this.freeUntil = this.releasedAt = 0;
    this.interruptedGrace = false;
    this.scoring.reset();
    delete this.headStart;
    delete this.find;
    this.questions = new Questions();
    this.roundId++;
    this.status = "waiting";
    this.stopAt = Infinity;
    const previous = this.engine;
    this.engine = new Engine(randomInt(10000), previous.hide);
    if (previous.islands)
      this.engine.islands = new Islands(previous.islands.rules, this.engine.seed);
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
    const continuous = this.status === "playing";
    const jump = p.holding || !p.ready || p.disconnected;
    const recovering = p.disconnected;
    if (recovering) this.reconnect(role, point, now);
    if (
      role === "host" &&
      continuous &&
      !this.headStart &&
      (g.returning || recovering || !g.allowed(g.host))
    ) {
      if (g.allowed(point)) {
        this.returnUntil = 0;
        g.returning = false;
      }
      g.host = point;
      g.blocked = !g.returning && !g.allowed(point);
      g.stop();
      if (!g.returning && g.blocked && !stop && !g.zone) g.resumeMovement();
      p.holding = p.outdated = false;
      p.issue = null;
      if (!g.returning && !g.blocked && !this.players.seeker.disconnected) g.check();
      return;
    }
    p.holding = p.outdated = false;
    p.issue = null;
    if (continuous && this.headStart) {
      g[role] = point;
      if (role === "seeker") this.headStart.locate(point);
    } else if (continuous) {
      g.move(
        role === "host",
        point,
        jump,
        !this.players[role === "host" ? "seeker" : "host"].disconnected,
      );
      if (role === "host") {
        if (stop) g.stop();
        this.stopAt = p.source === "Manual" && !stop ? now + 350 : Infinity;
      }
    } else {
      g[role] = point;
    }
  }
  // Only the first host start can precede GPS readiness.
  sharing = false;
  preparing = false;
  startIfReady(now: number) {
    if (!this.preparing || this.status !== "waiting" || !this.ready || this.close || this.tooFar)
      return;
    if (Object.values(this.players).some(p => p.holding || p.disconnected)) return;
    this.beginRound(now);
  }
  private beginRound(now: number) {
    this.preparing = false;
    this.durationLocked = true;
    if (this.headStartMinutes)
      this.headStart = new HeadStart([...this.engine.seeker], this.headStartMinutes * 60000);
    this.chooseCenter = false;
    this.scoring.start(now);
    this.play(now);
  }
  private input(role: Role, p: Message, now: number, transit: number) {
    const player = this.players[role],
      g = this.engine;
    const fields = (...keys: string[]) => exact(p, "action", ...keys);
    const bad = "invalidPayload";
    if (this.status === "complete" && !(this.sharing &&
      ["gps", "manual", "invalid", "source"].includes(String(p.action)))) {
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
      case "track":
        return this.track(role, p, now);
      case "receipt": {
        if (
          role !== "host" ||
          typeof p.questionId !== "string" ||
          !number(p.delayMs, 0, Number.MAX_SAFE_INTEGER) ||
          !fields("questionId", "delayMs")
        )
          return bad;
        const q = this.questions;
        if (!q.receipt(p.questionId, p.delayMs)) return bad;
        if (player.disconnected && p.delayMs > 0) this.freeUntil = now + q.dueMs - q.elapsedMs;
        return;
      }
      case "ask":
        if (
          this.headStart ||
          this.find?.status === "pending" ||
          role !== "seeker" ||
          this.status !== "playing" ||
          p.phase !== g.phase ||
          typeof p.card !== "string" ||
          !(p.card === "direction" ? fields("card", "phase", "axis") : fields("card", "phase")) ||
          !this.questions.ask(
            p.card,
            p.axis,
            g.zone ? 5 : g.hide.minutes[p.card],
            g.seeker,
            this.requireReceipt,
          )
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
        if (p.reason === "outside" || p.reason === "background") {
          player.invalidate(p.reason);
          if (role === "host") g.stop();
        } else player.missed(p.reason);
        return;
      case "source": {
        if (
          !fields("source") ||
          !(p.source === "GPS" || p.source === "Manual" || (p.source === "Auto" && role === "host"))
        )
          return bad;
        player.disconnected = false;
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
        if (
          !point(local, half) &&
          (this.status !== "playing" || (!player.disconnected && !g.returning))
        ) {
          player.invalidate("outside");
          return;
        }
        if (player.holding || player.disconnected) player.detector = new Detector();
        const estimate = player.detector.accept(
          local,
          p.capturedMs / 1000,
          p.accuracyM,
          p.speedMps as number | undefined,
          !g.zone && !this.headStart && role === "host",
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
      case "speed":
        if (!fields("speed") || !number(p.speed, 0, 10)) return bad;
        this.speed = p.speed;
        return;
      case "headStart":
        if (this.durationLocked || this.status !== "waiting" || this.scoring.player(role) !== 1)
          return "unauthorized";
        if (
          !fields("minutes") ||
          !number(p.minutes, 0, Number.MAX_SAFE_INTEGER / 60000) ||
          !Number.isInteger(p.minutes)
        )
          return bad;
        this.headStartMinutes = p.minutes;
        return;
      case "start":
        if (!fields() || this.status !== "waiting" || this.preparing) return "notReady";
        if (!this.sharing) {
          this.sharing = this.preparing = this.durationLocked = true;
          this.startIfReady(now);
          return;
        }
        if (!this.ready) return "notReady";
        if (this.close) return "tooClose";
        if (this.tooFar) return "tooFar";
        this.beginRound(now);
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
      sharing: this.sharing,
      preparing: this.preparing,
      center: this.center,
      sideM: half * 2,
      hide: g.hide,
      headStartMinutes: this.headStartMinutes,
      headStart: this.headStart?.state,
      waitingCircle:
        this.status === "waiting" && this.headStartMinutes && this.players.seeker.ready
          ? { center: g.seeker, radiusM: waitingRadius }
          : undefined,
      tooFar: this.tooFar,
      permanentQuestions: true,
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
        point: this.engine[role],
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
        islandMask: this.engine.islands?.mask,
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
    const showClock = !g.zone && !this.headStart && this.status === "playing";
    const secondsLeft = Math.max(0, Math.ceil((g.moveMs - 1e-6) / 1000));
    const clock = showClock
      ? {
          seconds: secondsLeft,
          moving: this.status === "playing" && g.moving && !g.freeMove && !g.returning,
        }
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
      this.returnUntil,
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
      const islandMask =
        points && g.islands && (!g.zone || transition)
          ? (g.islands?.compressedMask ?? "")
          : undefined;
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
            (!scoreChanged &&
              !questionChanged &&
              !points &&
              !seekerChanged &&
              !(clockChanged && g.hide.share)))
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
          ...(clock &&
            role === "seeker" &&
            g.hide.share && { moveClock: { seconds: secondsLeft } }),
          ...(q.result &&
            (!g.zone || q.misses === 4) && {
              hideResult: {
                id: q.result.id,
                kind: q.result.kind,
                misses: q.misses,
                ...(role === "host" && { awardMs: q.result.awardMs }),
              },
            }),
          ...(role === "host" && this.returnUntil > now && { returnMs: this.returnUntil - now }),
          ...(role === "host" && player.source === "GPS" && clock && { moveMs: g.moveMs }),
          ...(this.durable && { durable: true }),
          ...(player.disconnected && { recovering: true }),
          ...(Number.isFinite(player.captured) && { capturedMs: player.captured }),
          accepted: this.next[role] - 1,
          points,
          ...(islandMask !== undefined && { islandMask }),
          fixedOutline: g.zone && transition && !g.islands ? g.fixedOutline : undefined,
          snap: transition || !g.zone,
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
  }
}
