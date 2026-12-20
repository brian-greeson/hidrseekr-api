import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Client } from "./relay.js";

import { Game, exact, type Message } from "./game.js";
function fields(m: Message, ...keys: string[]) {
  return exact(m, "v", "type", ...keys);
}
function token() {
  return randomBytes(32).toString("base64url");
}

export type Summary = {
  id: string;
  started: number;
  ended: number;
  rounds: number;
  reason: string;
  hostMessages: number;
  seekerMessages: number;
};

export class Session {
  started?: number;
  snapshot?: Message;
  position?: Message;
  lastPosition?: number;
  hostMessages = 0;
  seekerMessages = 0;

  readonly id = randomUUID();
  readonly tokens = { host: token(), seeker: token() };
  pending?: { client: Client; requestId: string; expires: number };
  seeker?: Client;
  paired = false;
  needsState = true;
  deadline?: number;

  sync() {
    if (!this.host?.open || !this.seeker?.open) return;
    delete this.deadline;
    this.needsState = true;
    this.host.send({
      type: "syncRequired",
      sessionId: this.id,
      roundId: this.game.roundId,
      nextSeq: this.game.next.host,
    });
  }

  readonly game = new Game();
  constructor(
    public host: Client | undefined,
    readonly code: string,
    readonly expires: number,
  ) {}
}

export class Sessions {
  private total = 0;
  constructor(
    private now = Date.now,
    private archive?: (game: Summary) => void,
  ) {}

  overview() {
    return {
      total: this.total,
      games: Array.from(this.sessions.values(), (s) => ({
        id: s.id,
        started: s.started,
        created: s.expires - 120000,
        round: s.game.roundId,
        phase: s.snapshot?.phase,
        status: !s.paired
          ? s.pending
            ? "approval"
            : "pairing"
          : s.deadline
            ? "reconnecting"
            : s.needsState
              ? "syncing"
              : s.snapshot?.status,
        host: s.host?.id,
        seeker: s.seeker?.id ?? s.pending?.client.id,
        messages: s.hostMessages + s.seekerMessages,
      })),
    };
  }

  detail(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    return { state: s.snapshot, position: s.position, lastPosition: s.lastPosition };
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
    if (s.started !== undefined)
      this.archive?.({
        id: s.id,
        started: s.started,
        ended: this.now(),
        rounds: s.game.roundId,
        reason: byAdmin ? "admin" : reason,
        hostMessages: s.hostMessages,
        seekerMessages: s.seekerMessages,
      });
    this.sessions.delete(s.id);
    if (!s.paired) this.codes.delete(s.code);
    for (const c of [s.host, s.pending?.client, s.seeker]) {
      if (!c) continue;
      delete c.session;
      c.send({ type: "ended", reason });
      c.socket.close(1000);
    }
  }

  disconnect(c: Client, now: number) {
    const s = c.session;
    if (!s) return;
    if (s.pending?.client === c) return this.withdraw(s, "withdrawn");
    if (!s.paired) return this.end(s, "left");
    delete c.session;
    if (s.host === c) s.host = undefined;
    else delete s.seeker;
    delete s.position;
    delete s.lastPosition;
    s.deadline ??= now + 60000;
    s.needsState = true;
    (s.host ?? s.seeker)?.send({ type: "peerStatus", connected: false });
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
          role,
          sessionId: target.id,
          roundId: target.game.roundId,
          nextSeq: target.game.next[role],
          peerConnected: peer?.open ?? false,
        });
        peer?.send({ type: "peerStatus", connected: true });
        return target.sync();
      }
      case "create": {
        if (!fields(m)) return c.error("invalidMessage");
        if (s) return c.error("busy");
        if (this.sessions.size >= 128) return c.error("capacity");
        let code;
        do {
          code = randomInt(1000000).toString().padStart(6, "0");
        } while (this.codes.has(code));
        const session = new Session(c, code, now + 120000);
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
        if (!fields(m, "code") || typeof m.code !== "string" || !/^\d{6}$/.test(m.code))
          return c.error("invalidMessage");
        const target = this.codes.get(m.code);
        if (!target || !target.host?.open) return c.error("invalidCode");
        if (target.pending) return c.error("busy");
        const requestId = randomUUID();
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
        const pair = { type: "paired", sessionId: s.id, roundId: 1, nextSeq: 1 };
        c.send({ ...pair, role: "host" });
        s.seeker.send({ ...pair, role: "seeker", token: s.tokens.seeker });
        return s.sync();
      }
      case "withdraw":
        if (!fields(m)) return c.error("invalidMessage");
        if (!s || s.pending?.client !== c) return c.error("unauthorized");
        return this.withdraw(s, "withdrawn");
      case "state":
      case "outline":
      case "reset":
      case "position": {
        if (!s?.paired) return c.error("unauthorized");
        if (m.sessionId !== s.id) return c.error("wrongSession");
        const peer = c === s.host ? s.seeker : s.host;
        if (!peer?.open) return c.error("peerOffline");
        if (s.needsState && (m.type === "position" || m.type === "outline"))
          return c.error("syncRequired");
        const error = s.game.accept(c === s.host ? "host" : "seeker", m);
        if (error) return c.error(error);
        // Keep only the latest validated sample for live inspection, never a trail.
        const payload = m.payload as Message;
        if (m.type === "position") {
          s.seekerMessages++;
          s.position = payload;
          s.lastPosition = now;
        } else {
          s.hostMessages++;
          s.snapshot = m.type === "outline" ? { ...s.snapshot, ...payload } : payload;
          if (m.type === "reset") {
            delete s.position;
            delete s.lastPosition;
          }
        }
        s.needsState = false;
        return peer.send(m);
      }
      default:
        return c.error("unknownType");
    }
  }
}
