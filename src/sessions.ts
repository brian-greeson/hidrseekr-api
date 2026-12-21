import { Islands, validIslands } from "./islands.js";
import { validHide } from "./hide.js";
import { GameEvents, type Push } from "./alerts.js";
import { discard, type PhotoStore } from "./photos.js";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Client } from "./relay.js";

import { playerName, type RoundResult } from "./scoring.js";
import { Game, exact, record, type Message } from "./game.js";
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
  readonly tokens = { host: token(), seeker: token() };
  pending?: { client: Client; requestId: string; expires: number };
  seeker?: Client;
  paired = false;

  deadline?: number;

  private events = new GameEvents();

  publish(now: number, force = false) {
    if (!this.paired) return;
    this.game.tick(now);
    if (this.host?.open && this.seeker?.open) delete this.deadline;
    else if (this.game.status !== "playing" && !force) return;
    const body = this.events.change(this.game, force);
    const roundId = this.game.roundId;
    this.game.publish(
      now,
      this.id,
      (role, msg) => {
        const client = this[role];
        if (!client) return;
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

  readonly game = new Game();
  readonly photos = new Map<string, string>();
  constructor(
    public host: Client | undefined,
    readonly code: string,
    readonly expires: number,
    private push?: Push,
  ) {}
}

export class Sessions {
  private total = 0;
  constructor(
    private now = Date.now,
    private archive?: (game: Summary) => void,
    readonly store?: PhotoStore,
    private push?: Push,
  ) {}

  photoSession(id: string) {
    const s = this.sessions.get(id);
    return s?.paired ? s : undefined;
  }
  private clearPhotos(s: Session) {
    if (this.store) for (const key of s.photos.values()) void discard(this.store, key);
    s.photos.clear();
  }
  overview() {
    return {
      total: this.total,
      games: Array.from(this.sessions.values(), (s) => ({
        id: s.id,
        started: s.started,
        created: s.expires - 120000,
        round: s.game.roundId,
        phase: s.game.engine.phase,
        status: !s.paired
          ? s.pending
            ? "approval"
            : "pairing"
          : s.deadline
            ? "reconnecting"
            : s.game.status,
        host: s.host?.id,
        seeker: s.seeker?.id ?? s.pending?.client.id,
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

  private withdraw(s: Session, reason: string) {
    if (!s.pending) return;
    const { client, requestId } = s.pending;
    delete s.pending;
    delete client.session;
    for (const c of [client, s.host]) c?.send({ type: "joinClosed", reason, requestId });
  }

  private end(s: Session, reason: string, byAdmin = false) {
    if (s.started !== undefined) {
      const ended = this.now();
      s.game.tick(ended);
      this.archive?.({
        id: s.id,
        started: s.started,
        ended,
        ...s.game.scoring.history(s.game.questions.elapsedMs, ended),
        reason: byAdmin ? "admin" : reason,
        hostMessages: s.hostMessages,
        seekerMessages: s.seekerMessages,
      });
    }
    this.clearPhotos(s);
    this.sessions.delete(s.id);
    if (!s.paired) this.codes.delete(s.code);
    for (const c of [s.host, s.pending?.client, s.seeker]) {
      if (!c) continue;
      delete c.session;
      const me = s.game.scoring.player(c === s.host ? "host" : "seeker");
      c.send({
        type: "ended",
        reason,
        ...(reason === "finished" && { score: { ...s.game.board, me } }),
      });
      c.socket.close(1000);
    }
  }

  disconnect(c: Client, now: number) {
    const s = c.session;
    if (!s) return;
    if (s.pending?.client === c) return this.withdraw(s, "withdrawn");
    if (!s.paired) return this.end(s, "left");
    delete c.session;
    s.game.interrupt(s.host === c ? "host" : "seeker");
    if (s.host === c) s.host = undefined;
    else delete s.seeker;
    s.deadline ??= now + 60000;

    (s.host ?? s.seeker)?.send({ type: "peerStatus", connected: false });
  }

  tick(now: number) {
    for (const s of this.sessions.values()) s.publish(now);
  }

  expire(now: number) {
    for (const s of this.sessions.values()) {
      if (s.deadline !== undefined && now >= s.deadline) this.end(s, "timeout");
      else if (!s.paired && now >= s.expires) this.end(s, "codeExpired");
      else if (s.pending && now >= s.pending.expires) this.withdraw(s, "expired");
    }
    for (const [ip, times] of this.attempts) {
      if (times.at(-1)! <= now - 60000) this.attempts.delete(ip);
    }
  }

  handle(c: Client, m: Message, now: number) {
    this.expire(now);
    if (!c.open) return;
    const s = c.session;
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
      case "leave":
        if (!fields(m)) return c.error("invalidMessage");
        if (!s || s.pending?.client === c) return c.error("unauthorized");
        return this.end(s, "left");
      case "resume": {
        if (s) return c.error("busy");
        if (
          !fields(m, "sessionId", "token") ||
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
        c.session = target;
        c.send({
          type: "resumed",
          ...(this.push && { supportsAlerts: true }),
          role,
          sessionId: target.id,
          roundId: target.game.roundId,
          nextSeq: target.game.next[role],
          peerConnected: peer?.open ?? false,
        });
        peer?.send({ type: "peerStatus", connected: true });
        return target.publish(now, true);
      }
      case "create": {
        const name = playerName(m, 1);
        const keys = ["name", "hide", "islands"].filter((key) => key in m);
        if (!name || !fields(m, ...keys) || ("hide" in m && !validHide(m.hide)) ||
            ("islands" in m && !validIslands(m.islands)))
          return c.error("invalidMessage");
        if (s) return c.error("busy");
        if (this.sessions.size >= 128) return c.error("capacity");
        let code;
        do {
          code = randomInt(1000000).toString().padStart(6, "0");
        } while (this.codes.has(code));
        const session = new Session(c, code, now + 120000, this.push);
        session.game.scoring.names[1] = name;
        if (validHide(m.hide)) session.game.engine.hide = m.hide;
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
          !(fields(m, "code") || fields(m, "code", "name")) ||
          typeof m.code !== "string" ||
          !/^\d{6}$/.test(m.code)
        )
          return c.error("invalidMessage");
        const target = this.codes.get(m.code);
        if (!target || !target.host?.open) return c.error("invalidCode");
        if (target.pending) return c.error("busy");
        const requestId = randomUUID();
        target.game.scoring.names[2] = name;
        target.pending = { client: c, requestId, expires: Math.min(target.expires, now + 30000) };
        c.session = target;
        c.send({ type: "pending", requestId });
        return target.host.send({ type: "joinRequested", requestId });
      }
      case "decide": {
        if (!s || s.host !== c) return c.error("unauthorized");
        if (
          !fields(m, "requestId", "approve") ||
          typeof m.approve !== "boolean" ||
          typeof m.requestId !== "string"
        )
          return c.error("invalidMessage");
        if (!s.pending || s.pending.requestId !== m.requestId || !s.pending.client.open)
          return c.error("invalidRequest");
        if (!m.approve) return this.withdraw(s, "denied");
        s.seeker = s.pending.client;
        delete s.pending;
        s.paired = true;
        s.started = now;
        this.total++;
        this.codes.delete(s.code);
        const pair = {
          ...(this.push && { supportsAlerts: true }),
          type: "paired",
          sessionId: s.id,
          roundId: 1,
          nextSeq: 1,
        };
        c.send({ ...pair, role: "host" });
        s.seeker.send({ ...pair, role: "seeker", token: s.tokens.seeker });
        return s.publish(now, true);
      }
      case "withdraw":
        if (!fields(m)) return c.error("invalidMessage");
        if (!s || s.pending?.client !== c) return c.error("unauthorized");
        return this.withdraw(s, "withdrawn");
      case "input": {
        if (!s?.paired) return c.error("unauthorized");
        if (m.sessionId !== s.id) return c.error("wrongSession");
        if ((!s.host?.open || !s.seeker?.open) &&
            !(record(m.payload) && (m.payload.action === "gps" || m.payload.action === "invalid")))
          return c.error("peerOffline");
        const role = c === s.host ? "host" : "seeker";
        const round = s.game.roundId;
        const player = s.game.scoring.player(role);
        const error = s.game.accept(role, m, now, c.transit);
        if (error) return c.error(error);
        if (player === 1) s.hostMessages++;
        else s.seekerMessages++;
        if (record(m.payload) && m.payload.action === "endGame") return this.end(s, "finished");
        if (round !== s.game.roundId) this.clearPhotos(s);
        if (s.host && s.seeker && record(m.payload) && m.payload.action === "nextRound") {
          [s.host, s.seeker] = [s.seeker, s.host];
          [s.tokens.host, s.tokens.seeker] = [s.tokens.seeker, s.tokens.host];
        }
        const find = s.game.find;
        if (find && find.status !== "pending") {
          const key = s.photos.get(find.id);
          if (key && this.store) void discard(this.store, key);
          s.photos.delete(find.id);
        }
        return s.publish(now);
      }
      default:
        return c.error("unknownType");
    }
  }
}
