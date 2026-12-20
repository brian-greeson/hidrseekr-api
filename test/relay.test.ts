import { once, on } from "node:events";
import { WebSocket } from "ws";
import { vi, afterEach, beforeEach, expect, test } from "vitest";
import { Client, createRelayServer } from "../src/relay.js";

let time = 100000;
let server: ReturnType<typeof createRelayServer>;
let url: string;
const sockets = new Set<WebSocket>();

beforeEach(async () => {
  vi.stubEnv("ADMIN_PASSWORD", "test-password");
  vi.stubEnv("DATABASE_URL", "");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  time = 100000;
  server = createRelayServer(() => time);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  url = "ws://127.0.0.1:" + addr.port + "/v1/relay";
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const s of sockets) s.terminate();
  sockets.clear();
  vi.useRealTimers();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function phone() {
  const socket = new WebSocket(url);
  sockets.add(socket);
  const inbox = on(socket, "message");
  await once(socket, "open");
  return {
    socket,
    async next() {
      return JSON.parse((await inbox.next()).value![0]!.toString());
    },
    send(type: string, fields = {}) {
      socket.send(JSON.stringify({ v: 1, type, ...fields }));
    },
    async read(type: string) {
      const m = JSON.parse((await inbox.next()).value![0]!.toString());
      expect(m).toMatchObject({ v: 1, type });
      return m;
    },
    async error(code: string) {
      expect(await this.read("error")).toEqual({ v: 1, type: "error", code });
    },
  };
}

test("rejects bad envelopes without echoing data and caps incoming bytes", async () => {
  const p = await phone();
  p.socket.send("private");
  await p.error("invalidJson");
  p.socket.send(Buffer.from("secret"));
  await p.error("binary");
  p.send("create", { v: 2 });
  await p.error("unsupportedVersion");
  p.socket.send(" ".repeat(32766) + "{}");
  await p.error("invalidMessage");
  p.socket.send("x".repeat(32769));
  expect((await once(p.socket, "close"))[0]).toBe(1009);
});

test("limits floods", async () => {
  const p = await phone();
  for (let i = 0; i < 25; i++) p.send("unknown");
  expect((await once(p.socket, "close"))[0]).toBe(1008);
});

async function create() {
  const h = await phone();
  h.send("create");
  const created = await h.read("created");
  expect(created.code).toMatch(/^\d{6}$/);
  return { h, ...created } as {
    h: Awaited<ReturnType<typeof phone>>;
    code: string;
    sessionId: string;
    token: string;
  };
}
async function pair() {
  const host = await create();
  const { h, code, sessionId } = host;
  const j = await phone();
  j.send("join", { code });
  const { requestId } = await j.read("pending");
  expect(await h.read("joinRequested")).toEqual({ v: 1, type: "joinRequested", requestId });
  h.send("decide", { requestId, approve: true });
  const base = { v: 1, type: "paired", sessionId, roundId: 1, nextSeq: 1 };
  expect(await h.read("paired")).toEqual({ ...base, role: "host" });
  const result = await j.read("paired");
  expect(result).toEqual({ ...base, role: "seeker", token: expect.any(String) });
  expect(result.token).not.toBe(host.token);
  await h.read("syncRequired");
  return { ...host, j, seekerToken: result.token };
}

test("approval consumes code and binds both phones", async () => {
  const { h, code } = await pair();
  h.send("create");
  await h.error("busy");
  const other = await phone();
  other.send("join", { code });
  await other.error("invalidCode");
});

test("only one pending join, only host decides, slot can reopen", async () => {
  const { h, code } = await create();
  const a = await phone(),
    b = await phone();
  a.send("join", { code });
  b.send("join", { code });
  const { requestId } = await h.read("joinRequested");
  const first = await Promise.all([a, b].map((p) => p.next()));
  expect(first.map((m) => m.type).sort()).toEqual(["error", "pending"]);
  const j = first[0].type === "pending" ? a : b;
  j.send("decide", { requestId, approve: true });
  await j.error("unauthorized");
  h.send("decide", { requestId, approve: false });
  for (const p of [h, j]) expect((await p.read("joinClosed")).reason).toBe("denied");
  for (const reason of ["withdrawn", "expired"]) {
    j.send("join", { code });
    await j.read("pending");
    await h.read("joinRequested");
    if (reason === "withdrawn") j.send("withdraw");
    else {
      time += 30000;
      h.send("decide", { requestId, approve: true });
    }
    for (const p of [h, j]) expect((await p.read("joinClosed")).reason).toBe(reason);
    if (reason === "expired") await h.error("invalidRequest");
  }
});
test("code expiry cuts pending short and join limits survive socket changes", async () => {
  const { h, code } = await create();
  const j = await phone();
  time += 119999;
  j.send("join", { code });
  await j.read("pending");
  await h.read("joinRequested");
  time++;
  const other = await phone();
  for (let i = 0; i < 10; i++) {
    other.send("join", { code });
    await other.error(i < 9 ? "invalidCode" : "rateLimited");
  }
  for (const p of [h, j]) expect((await p.read("ended")).reason).toBe("codeExpired");
});

const outline = { phase: "chase", status: "playing", zone: null, points: [], snap: true };
const state = {
  ...outline,
  center: [40, -110],
  sideM: 1609.344,
  hostReady: true,
  seekerReady: true,
};
const position = {
  valid: true,
  point: [804.672, -804.672],
  source: "gps",
  accuracyM: 20,
  ageMs: 3000,
};
function frame(sessionId: string, payload: unknown, seq = 1, roundId = 1) {
  return { sessionId, payload, seq, roundId };
}
async function synced() {
  const p = await pair();
  p.h.send("state", frame(p.sessionId, state));
  expect((await p.j.read("state")).payload).toEqual(state);
  return p;
}

test("two isolated pairs, role restrictions, ordered exterior vertices and quiet state", async () => {
  const { h, j, sessionId: id } = await synced();
  const b = await synced();
  h.send("outline", frame(b.sessionId, outline, 2));
  await h.error("wrongSession");
  j.send("state", frame(id, state));
  await j.error("unauthorized");
  h.send("position", frame(id, position, 2));
  await h.error("unauthorized");
  let seq = 2;
  for (const n of [128, 129, 161]) {
    const payload = {
      ...outline,
      phase: "endgame",
      zone: { center: [0, 0], radiusM: 150 },
      points: Array.from({ length: n }, (_, i) => [i, 1000 - i]),
    };
    const message = frame(id, payload, seq++);
    h.send("outline", message);
    expect(await j.read("outline")).toEqual({ v: 1, type: "outline", ...message });
  }
  time += 5000;
  for (const p of [{ h, j, sessionId: id }, b]) {
    p.j.send("position", frame(p.sessionId, position));
    expect((await p.h.read("position")).sessionId).toBe(p.sessionId);
    p.h.send("state", frame(p.sessionId, state, 6));
    expect((await p.j.read("state")).sessionId).toBe(p.sessionId);
  }
});

test("rejects private or malformed fields before forwarding or advancing", async () => {
  const { h, j, sessionId: id } = await synced();
  const ring = { phase: "endgame", points: Array(128).fill([0, 0]) };
  for (const patch of [
    { route: [] },
    { seed: 42 },
    { hostFix: [0, 0] },
    { triggerRing: {} },
    { settings: {} },
    { center: [91, 0] },
    { sideM: 1 },
    { points: [[1, 2]] },
    { snap: 1 },
    { zone: {} },
    { ...ring, zone: { center: [0, 0], radiusM: 1, secret: 1 } },
    { ...ring, zone: { center: [805, 0], radiusM: 1 } },
    { ...ring, zone: { center: [0, 0], radiusM: 0 } },
    { points: Array(128).fill([1, 2, 3]) },
  ]) {
    h.send("state", frame(id, { ...state, ...patch }, 2));
    await h.error("invalidPayload");
  }
  h.send("state", { ...frame(id, state, 2), private: true });
  await h.error("invalidMessage");
  h.send("state", frame(id, state, 2));
  expect((await j.read("state")).seq).toBe(2);
  for (const patch of [
    { ageMs: 3001 },
    { ageMs: -1 },
    { accuracyM: 0 },
    { accuracyM: 21 },
    { point: [805, 0] },
    { source: "manual" },
    { valid: false },
    { source: "auto" },
  ]) {
    j.send("position", frame(id, { ...position, ...patch }));
    await j.error("invalidPayload");
  }
  for (const [i, payload] of [
    { ...position, source: "manual", ageMs: 0, accuracyM: 0 },
    { valid: false, reason: "stale" },
  ].entries()) {
    j.send("position", frame(id, payload, i + 1));
    expect((await h.read("position")).payload).toEqual(payload);
  }
});

test("reset advances exactly one round while retaining sender counters", async () => {
  const { h, j, sessionId: id } = await synced();
  h.send("reset", frame(id, state, 2, 3));
  await h.error("wrongRound");
  h.send("reset", frame(id, state, 2, 2));
  await h.error("invalidPayload");
  h.send("reset", frame(id, { ...state, status: "waiting" }, 2, 2));
  await j.read("reset");
  j.send("position", frame(id, position));
  await j.error("wrongRound");
  h.send("outline", frame(id, outline, 2, 2));
  await h.error("invalidSequence");
  h.send("outline", frame(id, outline, 4, 2));
  expect((await j.read("outline")).seq).toBe(4);
});

test("both directions wait for sync, reconnect preserves role and next sequence", async () => {
  const { h, j, sessionId, token, seekerToken } = await pair();
  j.send("position", frame(sessionId, position));
  await j.error("syncRequired");
  h.send("outline", frame(sessionId, outline));
  await h.error("syncRequired");
  h.send("state", frame(sessionId, state));
  await j.read("state");
  const r = await phone();
  r.send("resume", { sessionId, token: "bad" });
  await r.error("invalidResume");
  r.send("resume", { sessionId, token });
  await r.error("roleOccupied");
  h.socket.terminate();
  expect((await j.read("peerStatus")).connected).toBe(false);
  j.send("position", frame(sessionId, position));
  await j.error("peerOffline");
  time += 59999;
  r.send("resume", { sessionId, token });
  expect(await r.read("resumed")).toMatchObject({ role: "host", nextSeq: 2, peerConnected: true });
  expect((await j.read("peerStatus")).connected).toBe(true);
  await r.read("syncRequired");
  r.send("outline", frame(sessionId, outline, 2));
  await r.error("syncRequired");
  r.send("state", frame(sessionId, state, 1));
  await r.error("invalidSequence");
  r.send("reset", frame(sessionId, { ...state, status: "waiting" }, 2, 2));
  await j.read("reset");
  time += 2000;
  j.send("leave");
  for (const p of [j, r]) expect((await p.read("ended")).reason).toBe("left");
  const other = await phone();
  other.send("resume", { sessionId, token: seekerToken });
  await other.error("invalidResume");
});

test("first loss fixes deadline even if both drop and one returns", async () => {
  const { h, j, sessionId, seekerToken } = await synced();
  j.socket.terminate();
  await h.read("peerStatus");
  time += 40000;
  h.socket.close();
  await once(h.socket, "close");
  const r = await phone();
  r.send("resume", { sessionId, token: seekerToken });
  expect((await r.read("resumed")).peerConnected).toBe(false);
  time += 20000;
  vi.advanceTimersByTime(500);
  expect((await r.read("ended")).reason).toBe("timeout");
});

test("nonce stays local and missed protocol pong terminates dead socket", async () => {
  const p = await phone();
  p.send("ping", { nonce: "1" });
  expect(await p.read("pong")).toEqual({ v: 1, type: "pong", nonce: "1" });
  const dead = new WebSocket(url, { autoPong: false });
  sockets.add(dead);
  await once(dead, "open");
  time += 15000;
  vi.advanceTimersByTime(500);
  await once(dead, "ping");
  time += 15000;
  vi.advanceTimersByTime(500);
  expect((await once(dead, "close"))[0]).toBe(1006);
});

test("pending disconnect releases the slot and cannot terminate the host session", async () => {
  const { h, code } = await create();
  const p = await phone();
  p.send("join", { code });
  await p.read("pending");
  await h.read("joinRequested");
  p.send("leave");
  await p.error("unauthorized");
  p.socket.terminate();
  expect((await h.read("joinClosed")).reason).toBe("withdrawn");
  const replacement = await phone();
  replacement.send("join", { code });
  await replacement.read("pending");
  await h.read("joinRequested");
});

test("Swift fixture messages round trip without field changes", async () => {
  const { default: f } = await import("../docs/fixtures/relay.json", { with: { type: "json" } });
  const { h, j, sessionId } = await pair();
  for (const m of [f.state, f.outline, f.position, f.invalid, f.endgame, f.reset]) {
    const [sender, receiver] = m.type === "position" ? [j, h] : [h, j];
    const expected = { ...m, sessionId };
    sender.send(m.type, expected);
    expect(await receiver.read(m.type)).toEqual(expected);
  }
});

test("quiet pairing survives heartbeats and expires without new requests", async () => {
  const { h } = await create();
  for (let i = 1; i < 8; i++) {
    time += 15000;
    vi.advanceTimersByTime(500);
    await once(h.socket, "ping");
    h.send("ping", { nonce: String(i) });
    await h.read("pong");
  }
  time += 15000;
  vi.advanceTimersByTime(500);
  expect((await h.read("ended")).reason).toBe("codeExpired");
});

test("rejects query credentials and limits active connections", async () => {
  async function rejected(path: string, status: number) {
    const bad = new WebSocket(path);
    const [, res] = await once(bad, "unexpected-response");
    res.resume();
    expect(res.statusCode).toBe(status);
  }
  await rejected(url + "?key=test", 404);
  for (let i = 0; i < 128; i++) await phone();
  await rejected(url, 503);
});

test("slow receiver is disconnected before buffering more snapshots", async () => {
  const p = await phone();
  const client = new Client(p.socket, "loopback");
  vi.spyOn(p.socket, "bufferedAmount", "get").mockReturnValue(65535);
  const send = vi.spyOn(p.socket, "send");
  client.send({ type: "outline" });
  expect(send).not.toHaveBeenCalled();
  expect(p.socket.readyState).toBe(WebSocket.CLOSING);
});

test("full snapshots with identical vertices arrive on every status change", async () => {
  const { h, j, sessionId } = await synced();
  for (const [i, status] of ["paused", "playing", "playing"].entries()) {
    const message = frame(sessionId, { ...state, status }, i + 2);
    h.send("state", message);
    expect(await j.read("state")).toEqual({ v: 1, type: "state", ...message });
  }
});

async function admin(body?: object, path = "overview", cookie = "") {
  return fetch(url.replace("ws://", "http://").replace("/v1/relay", "/admin/") + path, {
    headers: { "X-Admin": "1", "Content-Type": "application/json", cookie },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
}
async function login() {
  const response = await admin({ password: "test-password" }, "login");
  expect(response.status).toBe(204);
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  return cookie.split(";")[0]!;
}

test("admin requires login, rejects cross-site actions and revokes sessions", async () => {
  expect((await admin()).status).toBe(401);
  expect((await admin({ password: "wrong" }, "login")).status).toBe(401);
  const cookie = await login();
  expect((await admin(undefined, "overview", cookie)).status).toBe(200);
  const endpoint = url.replace("ws://", "http://").replace("/v1/relay", "/admin/logout");
  expect((await fetch(endpoint, { method: "POST", headers: { cookie } })).status).toBe(403);
  expect((await admin({}, "logout", cookie)).status).toBe(204);
  expect((await admin(undefined, "overview", cookie)).status).toBe(401);
  const next = await login();
  time += 3600001;
  expect((await admin(undefined, "overview", next)).status).toBe(401);
});

test("admin login throttles failed attempts", async () => {
  for (let i = 0; i < 8; i++)
    expect((await admin({ password: "wrong" }, "login")).status).toBe(401);
  expect((await admin({ password: "wrong" }, "login")).status).toBe(429);
  time += 60001;
  await login();
});

test("admin shows current game and player details, disconnects clients and ends games", async () => {
  const cookie = await login();
  const { h, j, sessionId, token, seekerToken } = await synced();
  j.send("position", frame(sessionId, position));
  await h.read("position");
  const overview = (await (await admin(undefined, "overview", cookie)).json()) as {
    total: number;
    clients: unknown[];
    games: [{ seeker: string }];
  };
  expect(overview.total).toBe(1);
  expect(overview.clients).toHaveLength(2);
  expect(overview.games[0]).toMatchObject({
    id: sessionId,
    status: "playing",
    phase: "chase",
    messages: 2,
  });
  expect(JSON.stringify(overview)).not.toContain(token);
  expect(JSON.stringify(overview)).not.toContain(seekerToken);
  const path = "games/" + sessionId;
  expect((await admin(undefined, path)).status).toBe(401);
  const detail = async () => (await admin(undefined, path, cookie)).json();
  expect(await detail()).toEqual({ state, position, lastPosition: time });
  const lost = once(j.socket, "close");
  expect(
    (await admin({}, "clients/" + overview.games[0].seeker + "/disconnect", cookie)).status,
  ).toBe(204);
  await lost;
  await h.read("peerStatus");
  expect(await detail()).toEqual({ state });
  expect((await admin({}, path + "/end", cookie)).status).toBe(204);
  await h.read("ended");
  expect((await admin(undefined, path, cookie)).status).toBe(404);
  expect((await admin(undefined, "database", cookie)).status).toBe(200);
});
