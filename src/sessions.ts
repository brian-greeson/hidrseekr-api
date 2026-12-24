import { type CleanupRun, type PendingArchive, Recovery, absenceMs, snapshot } from "./recovery.js";
import { Islands, validIslands } from "./islands.js";
import { validHide, type HideRules } from "./hide.js";
import { GameEvents, type Push } from "./alerts.js";
import { discard, type PhotoStore } from "./photos.js";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Client } from "./relay.js";

import { playerName, type RoundResult } from "./scoring.js";
import { Game, exact, record, type Message } from "./game.js";
const dayMs = 86400000;
type ArchiveEntry = PendingArchive & { revision?: number };
const inviteLifetimeMs = 10 * 60 * 1000;

function fields(m: Message, ...keys: string[]) {
  return exact(m, "type", ...keys);
}
function token() {
  return randomBytes(32).toString("base64url");
}

export type Summary = {
  id: string;
  started: number;
  ended: number;
  rounds: RoundResult[];
  reason: string;
  players: { id: number; hidingMs: number }[];
  hostMessages: number;
  seekerMessages: number;
};

export class Session {
  started?: number;
  hostMessages = 0;
  seekerMessages = 0;

  readonly id = randomUUID();
  readonly leaveToken = token();
  readonly tokens = { host: token(), seeker: token() };
  seeker?: Client;
  paired = false;

  deadline?: number;

  revision = 0;
  private savedAt = -Infinity;
  private saving = false;
  private pending?: { bytes: Buffer; revision: number; captured: number[] };
  private waiting: (() => void)[] = [];
  private critical = "";
  private deferred = false;
  private forcePending = false;
  time = Date.now;
  ended = false;
  recoveryStore?: Recovery;

  // A routine write doesn't block map frames. A critical write holds publication
  // until this revision (or a later complete snapshot) has been committed.
  private barrier = 0;
  afterSave(fn: () => void) {
    if (!this.barrier) fn();
    else this.waiting.push(fn);
  }
  checkpoint(now: number, critical = true, archive?: Summary) {
    if (!this.recoveryStore || !this.paired || this.ended) return;
    if (!critical && now - this.savedAt < 1000) return;
    this.savedAt = now;
    const revision = ++this.revision;
    if (critical) this.barrier = revision;
    this.pending = {
      revision,
      bytes: snapshot(this, now, archive),
      captured: [this.game.players.host.captured, this.game.players.seeker.captured],
    };
    if (!this.saving) void this.flush();
  }
  private async flush() {
    const store = this.recoveryStore!;
    this.saving = true;
    while (this.pending && this.recoveryStore) {
      const item = this.pending;
      try {
        await store.write(this.id, item.revision, item.bytes);
      } catch {
        console.error("Game checkpoint pending retry");
        await new Promise((resolve) => setTimeout(resolve, 1000).unref());
        continue;
      }
      if (this.pending === item) delete this.pending;
      if (item.revision >= this.barrier) {
        this.barrier = 0;
        for (const fn of this.waiting.splice(0)) fn();
      }
      if (!this.ended && !this.barrier && this.revision === item.revision) {
        for (const [i, client] of [this.host, this.seeker].entries()) {
          const captured = item.captured[i];
          if (Number.isFinite(captured))
            client?.send({ type: "saved", sessionId: this.id, capturedMs: captured });
        }
      }
    }
    this.saving = false;
  }
  private events = new GameEvents();

  publish(now: number, force = false) {
    if (!this.paired || this.ended) return;
    this.game.tick(now);
    if (this.host?.open && this.seeker?.open) this.game.startIfReady(now);
    const g = this.game;
    const key = JSON.stringify([
      g.sharing,
      g.roundId,
      g.status,
      g.engine.phase,
      g.returnUntil,
      g.questions.open?.id,
      g.questions.pending,
      g.questions.history.length,
      g.find,
      g.headStart !== undefined,
    ]);
    if (key !== this.critical) {
      this.critical = key;
      this.checkpoint(now);
    } else if (this.host || this.seeker) this.checkpoint(now, false);
    if (this.barrier) {
      this.forcePending ||= force;
      if (!this.deferred) {
        this.deferred = true;
        this.afterSave(() => {
          const full = this.forcePending;
          this.forcePending = this.deferred = false;
          if (!this.ended) this.publish(this.time(), full);
        });
      }
      return;
    }
    if ((!this.host?.open || !this.seeker?.open) && g.status !== "playing" && !force) return;
    const body = this.events.change(this.game, force);
    const roundId = this.game.roundId;
    this.game.publish(
      now,
      this.id,
      (role, msg) => {
        const client = this[role];
        if (!client) return;
        if (!g.sharing && msg.type === "state" && record(msg.payload)) {
          const { center, own, seeker, waitingCircle, ...lobby } = msg.payload;
          return client.send({ ...msg, payload: lobby });
        }
        if (msg.type !== "state" || !body || !this.push || !client.alerts?.background)
          return client.send(msg);
        client.send({ ...msg, pushed: true });
        void this.push(client.alerts, body)
          .catch(() => false)
          .then((delivered) => {
            if (!delivered && client.session === this && this.game.roundId === roundId)
              client.send({ type: "sound", sessionId: this.id, roundId, reason: body });
          });
      },
      force,
    );
  }

  readonly game: Game;
  readonly photos = new Map<string, string>();
  constructor(
    public host: Client | undefined,
    readonly code: string,
    readonly expires: number,
    rules: HideRules,
    private push?: Push,
  ) {
    this.game = new Game(rules);
  }
}

export class Sessions {
  private total = 0;
  constructor(
    private now = Date.now,
    private archive?: (game: Summary) => Promise<boolean> | void,
    readonly store?: PhotoStore,
    private push?: Push,
    private recovery?: Recovery,
  ) {}
  private closed = false;
  close() {
    this.closed = true;
    for (const s of this.sessions.values()) delete s.recoveryStore;
    this.recovery?.close();
  }
  async restore() {
    if (!this.recovery) return;
    for (const archive of await this.recovery.loadArchives()) void this.commit(archive);
    for (const row of await this.recovery.load()) {
      const { version, at, archive, ...fields } = row;
      const s = Object.assign(
        new Session(undefined, "", at, row.game.engine.hide, this.push),
        fields,
      );
      s.time = this.now;
      s.paired = true;
      s.recoveryStore = this.recovery;
      if (archive) {
        void this.queueArchive(s, archive);
        continue;
      }
      // Legacy records have no evidence that both players agreed.
      if (!row.leaveToken || typeof row.game.sharing !== "boolean") {
        this.clearPhotos(s);
        await this.recovery.remove(s.id);
        continue;
      }
      s.deadline ??= at + absenceMs;
      if (s.game.find?.status !== "pending") s.game.scoring.release();
      s.game.interrupt("host");
      s.game.interrupt("seeker");
      this.sessions.set(s.id, s);
    }
    this.expire(this.now());
    try {
      this.lastCleanup = await this.recovery.lastCleanup();
    } catch {
      console.warn("Previous cleanup status unavailable");
    }
    this.nextCleanup = this.lastCleanup ? this.nextRun(this.lastCleanup) : this.now();
  }

  // Only terminal checkpoints enter this list. A live or resumable game is never eligible.
  private pendingArchives = new Map<string, ArchiveEntry>();

  private queueArchive(s: Session, summary: Summary) {
    return this.commit({ summary, photoKeys: [...s.photos.values()], revision: s.revision });
  }

  private async commit(entry: ArchiveEntry) {
    const { summary, photoKeys } = entry;
    if (this.recovery) this.pendingArchives.set(summary.id, entry);
    while (!this.closed) {
      try {
        const saved = await this.archive?.(summary);
        if (!this.recovery || saved === true) {
          await this.recovery?.remove(summary.id);
          this.pendingArchives.delete(summary.id);
          if (this.store) for (const key of photoKeys) void discard(this.store, key);
          return;
        }
      } catch {
        console.error("Archive pending retry");
      }
      await new Promise((resolve) => setTimeout(resolve, 5000).unref());
    }
  }

  private lastCleanup: CleanupRun | undefined;
  private nextCleanup = Infinity;
  private cleaning = false;

  private nextRun(run: CleanupRun) {
    return run.failed ? run.at + 3600000 : (Math.floor(run.at / dayMs) + 1) * dayMs;
  }

  private staleBatch() {
    const cutoff = this.now() - 30 * dayMs;
    const stale = [...this.pendingArchives.values()]
      .filter((entry) => entry.revision !== undefined && entry.summary.ended < cutoff)
      .sort((a, b) => a.summary.ended - b.summary.ended || a.summary.id.localeCompare(b.summary.id));
    const batch = stale.slice(0, 50);
    const preview = createHash("sha256")
      .update(JSON.stringify(batch.map(({ summary, revision }) => [summary.id, revision])))
      .digest("hex");
    return { cutoff, batch, preview, stale };
  }

  async cacheStatus() {
    if (!this.recovery) return { configured: false };
    const snapshots = await this.recovery.snapshotCount();
    const { cutoff, batch, preview, stale } = this.staleBatch();
    return {
      configured: true, snapshots, cutoff, stale: stale.length, preview,
      lastCleanup: this.lastCleanup,
      nextCleanup: this.nextCleanup,
      cleaning: this.cleaning,
      pending: this.pendingArchives.size,
      games: batch.map(({ summary }) => ({ id: summary.id, ended: summary.ended })),
    };
  }

  private async compact(entry: ArchiveEntry) {
    if (entry.revision === undefined || !this.recovery) return false;
    if (!(await this.recovery.compact(entry, entry.revision))) return false;
    delete entry.revision;
    return true;
  }

  async clearStale(preview: string) {
    if (!this.recovery || this.cleaning) return;
    const current = this.staleBatch();
    if (current.preview !== preview) return;
    this.cleaning = true;
    try {
      let cleared = 0;
      for (const entry of current.batch) if (await this.compact(entry)) cleared++;
      return { cleared };
    } finally {
      this.cleaning = false;
    }
  }

  // The relay has one writer. Take a fixed selection so new arrivals wait for the next run.
  private async dailyCleanup() {
    if (!this.recovery || this.cleaning || this.closed) return;
    this.cleaning = true;
    const run: CleanupRun = { at: this.now(), cleared: 0, failed: false };
    try {
      for (const entry of this.staleBatch().stale) {
        if (this.closed) return;
        if (await this.compact(entry)) run.cleared++;
      }
    } catch {
      run.failed = true;
      console.error("Valkey cleanup interrupted. Retrying in one hour.");
    } finally {
      if (!this.closed) {
        run.at = this.now();
        try {
          await this.recovery.recordCleanup(run);
        } catch {
          console.warn("Could not persist Valkey cleanup status");
        }
        this.lastCleanup = run;
        this.nextCleanup = this.nextRun(run);
      }
      this.cleaning = false;
    }
  }

  photoSession(id: string) {
    const s = this.sessions.get(id);
    return s?.paired ? s : undefined;
  }
  private clearPhotos(s: Session) {
    if (this.store)
      for (const key of s.photos.values()) s.afterSave(() => void discard(this.store!, key));
    s.photos.clear();
  }
  overview() {
    return {
      total: this.total,
      games: Array.from(this.sessions.values(), (s) => ({
        id: s.id,
        started: s.started,
        created: s.expires - inviteLifetimeMs,
        round: s.game.roundId,
        phase: s.game.engine.phase,
        status: !s.paired ? "pairing" : !s.host || !s.seeker ? "reconnecting" : s.game.status,
        host: s.host?.id,
        seeker: s.seeker?.id,
        messages: s.hostMessages + s.seekerMessages,
      })),
    };
  }

  detail(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    return s.game.detail(this.now());
  }

  stop(id: string) {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.end(s, "left", true);
    return true;
  }

  private sessions = new Map<string, Session>();
  private codes = new Map<string, Session>();
  private attempts = new Map<string, number[]>();

  private end(s: Session, reason: string, byAdmin = false, leaving?: Client) {
    if (s.started !== undefined) {
      const ended = reason === "timeout" && s.deadline !== undefined ? s.deadline : this.now();
      s.game.tick(ended);
      const summary: Summary = {
        id: s.id,
        started: s.started,
        ended,
        ...s.game.scoring.history(s.game.questions.elapsedMs, ended),
        reason: byAdmin ? "admin" : reason,
        hostMessages: s.hostMessages,
        seekerMessages: s.seekerMessages,
      };
      s.checkpoint(ended, true, summary);
      s.ended = true;
      s.afterSave(() => void this.queueArchive(s, summary));
    } else this.clearPhotos(s);
    this.sessions.delete(s.id);
    if (!s.paired) this.codes.delete(s.code);
    for (const c of [s.host, s.seeker]) {
      if (!c) continue;
      delete c.session;
      const me = s.game.scoring.player(c === s.host ? "host" : "seeker");
      const notify = () => {
        c.send({
          type: "ended",
          reason,
          ...(reason === "finished" && { score: { ...s.game.board, me } }),
        });
        c.socket.close(1000);
      };
      // Stop the peer immediately. Acknowledge Leave once closure is durable.
      if (c === leaving) s.afterSave(notify);
      else notify();
    }
  }

  disconnect(c: Client, now: number) {
    const s = c.session;
    if (!s) return;
    if (!s.paired) return this.end(s, "left");
    delete c.session;
    s.game.tick(now);
    s.game.interrupt(s.host === c ? "host" : "seeker");
    if (s.host === c) s.host = undefined;
    else delete s.seeker;
    if (!s.host && !s.seeker) s.deadline ??= now + absenceMs;
    s.checkpoint(now);

    const peer = s.host ?? s.seeker;
    s.afterSave(() => peer?.send({ type: "peerStatus", connected: false }));
  }

  tick(now: number) {
    for (const s of this.sessions.values()) s.publish(now);
    if (now >= this.nextCleanup && !this.cleaning) void this.dailyCleanup();
  }

  expire(now: number) {
    for (const s of this.sessions.values()) {
      if (s.deadline !== undefined && now > s.deadline) this.end(s, "timeout");
      else if (!s.paired && now >= s.expires) this.end(s, "codeExpired");
    }
    for (const [ip, times] of this.attempts) {
      if (times.at(-1)! <= now - 60000) this.attempts.delete(ip);
    }
  }

  handle(c: Client, m: Message, now: number) {
    this.expire(now);
    if (!c.open) return;
    const s = c.session;
    if (
      (m.type === "create" || m.type === "join" || m.type === "resume") &&
      m.protocolVersion !== 3
    )
      return c.error("updateRequired");
    switch (m.type) {
      case "alerts":
        if (!this.push || !s?.paired || (c !== s.host && c !== s.seeker))
          return c.error("unauthorized");
        if (
          !fields(m, "token", "sandbox", "background") ||
          typeof m.token !== "string" ||
          !/^(?:[a-f0-9]{2}){16,128}$/.test(m.token) ||
          typeof m.sandbox !== "boolean" ||
          typeof m.background !== "boolean"
        )
          return c.error("invalidMessage");
        c.alerts = { token: m.token, sandbox: m.sandbox, background: m.background };
        return;
      case "ping":
        if (!fields(m, "nonce") || typeof m.nonce !== "string" || m.nonce.length > 64)
          return c.error("invalidMessage");
        return c.send({ type: "pong", nonce: m.nonce });
      case "cancelGame": {
        if (s || !fields(m, "sessionId", "token") || typeof m.sessionId !== "string" ||
          typeof m.token !== "string") return c.error("invalidMessage");
        const target = this.sessions.get(m.sessionId);
        const acknowledge = () => c.send({ type: "ended", reason: "left", sessionId: m.sessionId });
        if (target?.leaveToken !== m.token) return acknowledge();
        this.end(target, "left");
        return target.afterSave(acknowledge);
      }
      case "leave":
        if (!fields(m)) return c.error("invalidMessage");
        if (!s) return c.error("unauthorized");
        return this.end(s, "left", false, c);
      case "resume": {
        if (s) return c.error("busy");
        if (
          !fields(m, "protocolVersion", "sessionId", "token") ||
          typeof m.sessionId !== "string" ||
          typeof m.token !== "string"
        )
          return c.error("invalidMessage");
        const target = this.sessions.get(m.sessionId);
        if (!target?.paired) return c.error("invalidResume");
        const role =
          m.token === target.tokens.host
            ? "host"
            : m.token === target.tokens.seeker
              ? "seeker"
              : null;
        if (!role) return c.error("invalidResume");
        if (target[role]) return c.error("roleOccupied");
        const peer = role === "host" ? target.seeker : target.host;
        target[role] = c;
        delete target.deadline;
        target.checkpoint(now);
        c.session = target;
        target.afterSave(() =>
          !target.ended && c.send({
            type: "resumed",
            ...(this.push && { supportsAlerts: true }),
            role,
            sessionId: target.id,
            roundId: target.game.roundId,
            nextSeq: target.game.next[role],
            peerConnected: peer?.open ?? false,
          }),
        );
        target.afterSave(() => peer?.send({ type: "peerStatus", connected: true }));
        return target.publish(now, true);
      }
      case "create": {
        const name = playerName(m, 1);
        const keys = ["name", "hide", "islands"].filter((key) => key in m);
        if (
          !name ||
          m.consent !== true || !fields(m, "protocolVersion", "consent", ...keys) ||
          !validHide(m.hide) ||
          ("islands" in m && !validIslands(m.islands))
        )
          return c.error("invalidMessage");
        if (s) return c.error("busy");
        if (this.sessions.size >= 128) return c.error("capacity");
        let code;
        do {
          code = randomInt(1000000).toString().padStart(6, "0");
        } while (this.codes.has(code));
        const session = new Session(c, code, now + inviteLifetimeMs, m.hide, this.push);
        session.time = this.now;
        if (this.recovery) session.recoveryStore = this.recovery;
        session.game.requireReceipt = true;
        session.game.durable = !!this.recovery;
        session.game.scoring.names[1] = name;
        if (validIslands(m.islands))
          session.game.engine.islands = new Islands(m.islands, session.game.engine.seed);
        c.session = session;
        this.sessions.set(session.id, session);
        this.codes.set(code, session);
        return c.send({ type: "created", sessionId: session.id, token: session.tokens.host, code });
      }
      case "join": {
        if (s) return c.error("busy");
        const attempts = (this.attempts.get(c.ip) ?? []).filter((t) => t > now - 60000);
        if (attempts.length >= 10 || (!attempts.length && this.attempts.size >= 1024))
          return c.error("rateLimited");
        this.attempts.set(c.ip, [...attempts, now]);
        const name = playerName(m, 2);
        if (
          !name ||
          m.consent !== true || !fields(m, "protocolVersion", "consent", "code", ...("name" in m ? ["name"] : [])) ||
          typeof m.code !== "string" ||
          !/^\d{6}$/.test(m.code)
        )
          return c.error("invalidMessage");
        const target = this.codes.get(m.code);
        if (!target || !target.host?.open) return c.error("invalidCode");
        target.game.scoring.names[2] = name;
        target.seeker = c;
        c.session = target;
        target.paired = true;
        target.started = now;
        this.total++;
        this.codes.delete(target.code);
        const pair = {
          ...(this.push && { supportsAlerts: true }),
          type: "paired",
          leaveToken: target.leaveToken,
          sessionId: target.id,
          roundId: 1,
          nextSeq: 1,
        };
        const host = target.host;
        target.checkpoint(now);
        target.afterSave(() => {
          if (target.ended) return;
          host.send({ ...pair, role: "host" });
          c.send({ ...pair, role: "seeker", token: target.tokens.seeker });
        });
        return target.publish(now, true);
      }
      case "input": {
        if (!s?.paired) return c.error("unauthorized");
        if (m.sessionId !== s.id) return c.error("wrongSession");
        if (
          (!s.host?.open || !s.seeker?.open) &&
          !(
            record(m.payload) &&
            [
              "gps",
              "invalid",
              "track",
              "receipt",
              "ask",
              "submit",
              "cantAnswer",
              "confirmFind",
              "rejectFind",
              "endGame",
            ].includes(String(m.payload.action))
          )
        )
          return c.error("peerOffline");
        const role = c === s.host ? "host" : "seeker";
        if (!s.game.sharing && record(m.payload) &&
          !["source", "headStart", "start", "invalid", "speed"].includes(String(m.payload.action)))
          return c.error("notReady");
        const round = s.game.roundId;
        const player = s.game.scoring.player(role);
        const error = s.game.accept(role, m, now, c.transit);
        if (error) return c.error(error);
        if (player === 1) s.hostMessages++;
        else s.seekerMessages++;
        if (record(m.payload) && m.payload.action === "endGame") return this.end(s, "finished");
        const oldPhotos = round !== s.game.roundId ? [...s.photos.values()] : [];
        if (oldPhotos.length) s.photos.clear();
        if (s.host && s.seeker && record(m.payload) && m.payload.action === "nextRound") {
          [s.host, s.seeker] = [s.seeker, s.host];
          [s.tokens.host, s.tokens.seeker] = [s.tokens.seeker, s.tokens.host];
        }
        if (record(m.payload) && !["manual", "gps", "invalid"].includes(String(m.payload.action)))
          s.checkpoint(now);
        if (this.store)
          for (const key of oldPhotos) s.afterSave(() => void discard(this.store!, key));
        const find = s.game.find;
        if (find && find.status !== "pending") {
          const key = s.photos.get(find.id);
          if (key && this.store) s.afterSave(() => void discard(this.store!, key));
          s.photos.delete(find.id);
        }
        return s.publish(now, record(m.payload) && m.payload.action === "track");
      }
      default:
        return c.error("unknownType");
    }
  }
}
