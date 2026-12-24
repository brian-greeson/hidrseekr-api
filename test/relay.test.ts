import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import sharp from "sharp";
import { once, on } from "node:events";
import { WebSocket } from "ws";
import { vi, afterEach, beforeEach, expect, test } from "vitest";
import { Client, createRelayServer } from "../src/relay.js";

// Existing relay scenarios exercise immediate Chase and exact sequence numbers.
vi.mock("../src/game.js", async (original) => {
  const module = await original<typeof import("../src/game.js")>();
  return { ...module, Game: class extends module.Game { override headStartMinutes = 0; } };
});

const images = new Map<string, Buffer>();
let holdUpload: Promise<void> | undefined;
let time = 100000;
let server: ReturnType<typeof createRelayServer>;
let url: string;
const sockets = new Set<WebSocket>();

beforeEach(async () => {
  vi.stubEnv("ADMIN_PASSWORD", "test-password");
  vi.stubEnv("DATABASE_URL", "");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  time = 100000;
  images.clear();
  holdUpload = undefined;
  server = createRelayServer(() => time, {
    async put(key, data) {
      images.set(key, data);
      await holdUpload;
    },
    async get(key) {
      return images.get(key)!;
    },
    async remove(key) {
      images.delete(key);
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  url = "ws://127.0.0.1:" + addr.port + "/relay";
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
      socket.send(JSON.stringify({
        type,
        ...(["create", "join"].includes(type) && { consent: true }),
        ...(["create", "join", "resume"].includes(type) && { protocolVersion: 3 }),
        ...(type === "create" && { hide: gameRules }),
        ...fields,
      }));
    },
    async read(type: string) {
      const m = JSON.parse((await inbox.next()).value![0]!.toString());
      expect(m).toMatchObject({ type });
      return m;
    },
    async error(code: string) {
      expect(await this.read("error")).toEqual({ type: "error", code });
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
  await p.error("invalidMessage");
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

async function create(islands = false) {
  const h = await phone();
  h.send("create", islands ? { islands: { perMinute: 4, variation: 10, protectionFt: 250 } } : {});
  const created = await h.read("created");
  expect(created.code).toMatch(/^\d{6}$/);
  return { h, ...created } as {
    h: Awaited<ReturnType<typeof phone>>;
    code: string;
    sessionId: string;
    token: string;
  };
}
async function pair(islands = false) {
  const host = await create(islands);
  const { h, code, sessionId } = host;
  const j = await phone();
  j.send("join", { code });
  const base = { type: "paired", leaveToken: expect.any(String), sessionId, roundId: 1, nextSeq: 1 };
  expect(await h.read("paired")).toEqual({ ...base, role: "host" });
  const result = await j.read("paired");
  expect(result).toEqual({ ...base, role: "seeker", token: expect.any(String) });
  expect(result.token).not.toBe(host.token);
  await maps(h, j);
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

test("the first join consumes the invite even with simultaneous attempts", async () => {
  const { h, code } = await create();
  const a = await phone(), b = await phone();
  a.send("join", { code });
  b.send("join", { code });
  await h.read("paired");
  const first = await Promise.all([a, b].map((p) => p.next()));
  expect(first.map((m) => m.type).sort()).toEqual(["error", "paired"]);
  expect(first.find((m) => m.type === "error")?.code).toBe("invalidCode");
});

test("invites expire at exactly ten minutes and join limits survive socket changes", async () => {
  const { h, code } = await create();
  time += 600000;
  const other = await phone();
  for (let i = 0; i < 10; i++) {
    other.send("join", { code });
    await other.error("invalidCode");
  }
  const retry = await phone();
  retry.send("join", { code });
  await retry.error("rateLimited");
  expect((await h.read("ended")).reason).toBe("codeExpired");
});

function frame(sessionId: string, payload: unknown, seq = 1, roundId = 1) {
  return { sessionId, payload, seq, roundId };
}
type Phone = Awaited<ReturnType<typeof phone>>;
async function maps(h: Phone, j: Phone) {
  const a = await h.read("state"),
    b = await j.read("state");
  expect(a.seq).toBe(b.seq);
  expect(a.payload.hide).toEqual(gameRules);
  expect(b.payload.hide).toEqual(gameRules);
  for (const key of ["settings", "mode", "route"]) expect(a.payload).not.toHaveProperty(key);
  expect(a.payload.points).toEqual(b.payload.points);
  expect(a.payload.zone).toEqual(b.payload.zone);
  expect(a.payload.seeker).toEqual(b.payload.own);
  expect(
    Object.keys(b.payload).every((k) =>
      [
        "sharing", "preparing", "hide", "hideResult", "islandMask", "capturedMs", "recovering",
        "headStartMinutes", "canEditDuration", "tooFar", "waitingCircle", "headStart",
        "score",
        "accepted",
        "questions",
        "find",
        "center",
        "sideM",
        "permanentQuestions",
        "fixedOutline",
        "status",
        "phase",
        "zone",
        "hostHolding",
        "seekerHolding",
        "hostOutdated",
        "seekerOutdated",
        "hostReady",
        "seekerReady",
        "reason",
        "points",
        "snap",
        "own",
        "source",
        "issue",
      ].includes(k),
    ),
  ).toBe(true);
  return a.payload;
}
const manual = { action: "source", source: "Manual" };
async function synced(islands = false) {
  const p = await pair(islands);
  const { h, j, sessionId } = p;
  for (const c of [h, j]) {
    c.send("input", frame(sessionId, manual));
    await maps(h, j);
  }
  h.send("input", frame(sessionId, { action: "start" }, 2));
  expect((await maps(h, j)).status).toEqual("playing");
  return p;
}

test("two games isolate roles, accept only input and reject stale data", async () => {
  const { h, j, sessionId } = await synced();
  const other = await synced();
  other.j.send("input", frame(sessionId, manual, 2));
  await other.j.error("wrongSession");
  h.send("state", frame(sessionId, {}, 3));
  await h.error("unknownType");
  j.send("input", frame(sessionId, { action: "phase", mode: "Endgame" }, 2));
  await j.error("unauthorized");
  j.send(
    "input",
    frame(sessionId, { action: "manual", point: [0, 0], ended: true, hider: [1, 2] }, 2),
  );
  await j.error("invalidPayload");
  j.send("input", frame(sessionId, manual, 1));
  await j.error("invalidSequence");
  h.send("input", frame(sessionId, { action: "reset" }, 3));
  expect((await maps(h, j)).status).toBe("waiting");
  j.send("input", frame(sessionId, manual, 2));
  await j.error("wrongRound");
  other.h.send("input", frame(other.sessionId, { action: "pause" }, 3));
  await other.h.error("invalidPayload");
});
test("hold missing GPS through delays and recover without a phantom crossing", async () => {
  const { default: f } = await import("../docs/fixtures/relay.json", { with: { type: "json" } });
  const { h, j, sessionId } = await pair();
  h.send("input", frame(sessionId, { action: "start" }));
  expect(await maps(h, j)).toMatchObject({ sharing: true, preparing: true });
  h.send("input", frame(sessionId, f.hostGPS.payload, 2));
  await maps(h, j);
  j.send("input", frame(sessionId, f.seekerGPS.payload));
  expect(await maps(h, j)).toMatchObject({ status: "playing", capturedMs: f.hostGPS.payload.capturedMs });
  h.send("input", frame(sessionId, f.hostGPS.payload, 3));
  await h.error("oldFix");
  time += 3001;
  h.send("ping", { nonce: "a" });
  await h.read("pong");
  vi.advanceTimersByTime(50);
  expect(await maps(h, j)).toMatchObject({ status: "playing", hostHolding: true, seekerHolding: true });
  time += 12000;
  vi.advanceTimersByTime(50);
  expect(await maps(h, j)).toMatchObject({ status: "playing", hostOutdated: true, seekerOutdated: true });
  const gps = { ...f.hostGPS.payload, capturedMs: f.hostGPS.payload.capturedMs + 16000 };
  h.send("input", frame(sessionId, gps, 3));
  expect(await maps(h, j)).not.toHaveProperty("hostHolding");
  j.send("input", frame(sessionId, { ...gps, coordinate: [45.52, -122.624] }, 2));
  expect(await maps(h, j)).toMatchObject({ status: "playing", phase: "chase" });
  j.send(
    "input",
    frame(sessionId, { ...gps, capturedMs: gps.capturedMs + 1000, accuracyM: 21 }, 3),
  );
  expect(await maps(h, j)).toMatchObject({ status: "playing", seekerHolding: true });
  j.send("input", frame(sessionId, { ...gps, capturedMs: gps.capturedMs + 2000 }, 4));
  expect(await maps(h, j)).toMatchObject({ phase: "endgame", zone: { center: [0, 0] } });
});
test("a disconnect preserves the other phone's GPS and round clock", async () => {
  const { default: f } = await import("../docs/fixtures/relay.json", { with: { type: "json" } });
  const { h, j, sessionId, seekerToken } = await pair();
  h.send("input", frame(sessionId, { action: "start" }));
  expect(await maps(h, j)).toMatchObject({ sharing: true, preparing: true });
  h.send("input", frame(sessionId, f.hostGPS.payload, 2));
  await maps(h, j);
  j.send("input", frame(sessionId, f.seekerGPS.payload));
  await maps(h, j);
  j.socket.terminate();
  await h.read("peerStatus");
  time += 5000;
  h.send("input", frame(sessionId, { ...f.hostGPS.payload,
    capturedMs: f.hostGPS.payload.capturedMs + 5000 }, 3));
  const state = (await h.read("state")).payload;
  expect(state).toMatchObject({ status: "playing", accepted: 3, hostReady: true, seekerHolding: true });
  expect(state).not.toHaveProperty("hostHolding");
  const r = await phone();
  r.send("resume", { sessionId, token: seekerToken });
  await r.read("resumed");
  await h.read("peerStatus");
  expect(await maps(h, r)).toMatchObject({ status: "playing", hostReady: true, seekerHolding: true });
  r.send("input", frame(sessionId, { ...f.seekerGPS.payload,
    capturedMs: f.seekerGPS.payload.capturedMs + 5000 }, 2));
  expect(await maps(h, r)).not.toHaveProperty("seekerHolding");
});
test("contact and exterior maps are immediate, reconnection keeps the round running", async () => {
  const { h, j, sessionId, seekerToken } = await synced();
  j.send("input", frame(sessionId, { action: "manual", point: [-440, -460], ended: true }, 2));
  expect((await maps(h, j)).phase).toBe("endgame");
  h.send("input", frame(sessionId, { action: "manual", point: [-363, -460], ended: true }, 3));
  expect((await maps(h, j)).points.length).toBe(161);

  j.socket.terminate();
  await h.read("peerStatus");
  const r = await phone();
  r.send("resume", { sessionId, token: seekerToken });
  expect((await r.read("resumed")).nextSeq).toBe(3);
  await h.read("peerStatus");
  expect((await maps(h, r)).status).toBe("playing");
});
test("one connected player keeps a session alive after the other drops", async () => {
  const { h, j, sessionId, seekerToken } = await synced();
  j.socket.terminate();
  await h.read("peerStatus");
  time += 40000;
  h.socket.close();
  await once(h.socket, "close");
  const r = await phone();
  r.send("resume", { sessionId, token: seekerToken });
  expect((await r.read("resumed")).peerConnected).toBe(false);
  expect((await r.read("state")).payload.status).toBe("playing");
  time += 14400001;
  vi.advanceTimersByTime(50);
  expect((await r.read("state")).payload.status).toBe("playing");
});

test("nonce stays local and missed protocol pong terminates dead socket", async () => {
  const p = await phone();
  p.send("ping", { nonce: "1" });
  expect(await p.read("pong")).toEqual({ type: "pong", nonce: "1" });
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

test("the code works just before ten minutes with no approval", async () => {
  const { h, code } = await create();
  const j = await phone();
  time += 599999;
  j.send("join", { code });
  await h.read("paired");
  await j.read("paired");
});

test("quiet pairing survives heartbeats and expires without new requests", async () => {
  const { h } = await create();
  for (let i = 1; i < 40; i++) {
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

async function admin(body?: object, path = "overview", cookie = "") {
  return fetch(url.replace("ws://", "http://").replace("/relay", "/admin/") + path, {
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
  const endpoint = url.replace("ws://", "http://").replace("/relay", "/admin/logout");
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
    messages: 3,
  });
  expect(JSON.stringify(overview)).not.toContain(token);
  expect(JSON.stringify(overview)).not.toContain(seekerToken);
  const path = "games/" + sessionId;
  expect((await admin(undefined, path)).status).toBe(401);
  const detail = async () => (await admin(undefined, path, cookie)).json();
  expect(await detail()).toMatchObject({
    host: { valid: true, source: "Manual" },
    seeker: { valid: true },
    triggerM: 76.2,
  });
  const lost = once(j.socket, "close");
  expect(
    (await admin({}, "clients/" + overview.games[0].seeker + "/disconnect", cookie)).status,
  ).toBe(204);
  await lost;
  await h.read("peerStatus");
  expect(await detail()).toMatchObject({ host: { valid: true }, seeker: { valid: true } });
  expect((await admin({}, path + "/end", cookie)).status).toBe(204);
  await h.read("ended");
  expect((await admin(undefined, path, cookie)).status).toBe(404);
  expect((await admin(undefined, "database", cookie)).status).toBe(200);
});

test("reset cannot make a backgrounded Manual player ready before foreground confirmation", async () => {
  const { h, j, sessionId } = await synced();
  j.send("input", frame(sessionId, { action: "invalid", reason: "background" }, 2));
  expect(await maps(h, j)).toMatchObject({ status: "playing", seekerReady: false });
  h.send("input", frame(sessionId, { action: "reset" }, 3));
  expect(await maps(h, j)).toMatchObject({
    status: "waiting",
    hostReady: true,
    seekerReady: false,
  });
  h.send("input", frame(sessionId, { action: "start" }, 4, 2));
  await h.error("notReady");
  j.send("input", frame(sessionId, manual, 3, 2));
  expect(await maps(h, j)).toMatchObject({ status: "waiting", seekerReady: true });
  h.send("input", frame(sessionId, { action: "start" }, 5, 2));
  expect((await maps(h, j)).status).toBe("playing");
});

test("photo delivery checks credentials, shares only accepted JPEGs and deletes on reset", async () => {
  const { h, j, sessionId, token, seekerToken } = await synced();
  j.send("input", frame(sessionId, { action: "ask", phase: "chase", card: "feet" }, 2));
  const id = (await maps(h, j)).questions.open.id;
  h.send("input", frame(sessionId, {action:"receipt",questionId:id,delayMs:0},3));
  await maps(h,j);
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/" + id);
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
    .jpeg()
    .withMetadata()
    .toBuffer();
  const put = (credential: string, body = data) =>
    fetch(path, {
      method: "PUT",
      headers: { Authorization: "Bearer " + credential, "Content-Type": "image/jpeg" },
      body: new Uint8Array(body),
    });
  expect((await fetch(path)).status).toBe(403);
  expect((await put(seekerToken)).status).toBe(403);
  expect((await put(token, Buffer.from("invalid"))).status).toBe(400);
  expect((await put(token)).status).toBe(201);
  expect((await maps(h, j)).questions.cooldown.feet).toBe(300);
  for (const phone of [h, j]) expect((await phone.read("answers")).answers[0].id).toBe(id);
  expect((await put(token)).status).toBe(409);
  const get = (credential: string) =>
    fetch(path, { headers: { Authorization: "Bearer " + credential } });
  const other = await pair();
  expect((await get(other.token)).status).toBe(403);
  const res = await get(seekerToken);
  expect(res.status).toBe(200);
  expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).exif).toBeUndefined();
  expect(images.size).toBe(1);
  h.send("input", frame(sessionId, { action: "reset" }, 4));
  await maps(h, j);
  expect(images.size).toBe(0);
  expect((await get(seekerToken)).status).toBe(403);
});

test("Endgame during a pending upload discards the photo and leaves the next card available", async () => {
  const { h, j, sessionId, token } = await synced();
  j.send("input", frame(sessionId, { action: "ask", phase: "chase", card: "selfie" }, 2));
  const id = (await maps(h, j)).questions.open.id;
  h.send("input", frame(sessionId, {action:"receipt",questionId:id,delayMs:0},3));
  await maps(h,j);
  const gate = Promise.withResolvers<void>();
  holdUpload = gate.promise;
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/" + id);
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } })
    .jpeg()
    .toBuffer();
  const upload = fetch(path, {
    method: "PUT",
    body: new Uint8Array(bytes),
    headers: { Authorization: "Bearer " + token, "Content-Type": "image/jpeg" },
  });
  try {
    await vi.waitFor(() => expect(images.size).toBe(1));
    h.send("input", frame(sessionId, { action: "manual", point: [368, 420], ended: true }, 4));
    expect((await maps(h, j)).questions.open).toBeUndefined();
    j.send("input", frame(sessionId, { action: "ask", phase: "endgame", card: "selfie" }, 3));
    expect((await maps(h, j)).questions.open.id).not.toBe(id);
  } finally {
    gate.resolve();
  }
  expect((await upload).status).toBe(409);
  expect(images.size).toBe(0);
});

test("failed photo storage leaves the same prompt open for retry and leaving clears the retry", async () => {
  const { h, j, sessionId, token } = await synced();
  j.send("input", frame(sessionId, { action: "ask", phase: "chase", card: "street" }, 2));
  const id = (await maps(h, j)).questions.open.id;
  h.send("input", frame(sessionId, {action:"receipt",questionId:id,delayMs:0},3));
  await maps(h,j);
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/" + id);
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } })
    .jpeg()
    .toBuffer();
  const upload = () =>
    fetch(path, {
      method: "PUT",
      body: new Uint8Array(bytes),
      headers: { Authorization: "Bearer " + token, "Content-Type": "image/jpeg" },
    });
  const gate = Promise.withResolvers<void>();
  holdUpload = gate.promise;
  const first = upload();
  await vi.waitFor(() => expect(images.size).toBe(1));
  gate.reject(new Error("interrupted transfer"));
  expect((await first).status).toBe(503);
  expect(images.size).toBe(0);
  holdUpload = undefined;
  expect((await upload()).status).toBe(201);
  expect((await maps(h, j)).questions.cooldown.street).toBe(300);
  for (const phone of [h, j]) expect((await phone.read("answers")).answers).toHaveLength(1);
  j.send("leave");
  await h.read("ended");
  expect(images.size).toBe(0);
});

test("moving the seeker preserves the original North reference and submits the final answer to both phones", async () => {
  const { h, j, sessionId } = await synced();
  j.send(
    "input",
    frame(sessionId, { action: "ask", phase: "chase", card: "direction", axis: "North" }, 2),
  );
  const first = await maps(h, j);
  expect(first.preview).toBe(true);
  const questionId = first.questions.open.id;
  h.send("input",frame(sessionId,{action:"receipt",questionId,delayMs:0},3));
  await maps(h,j);
  time += 100;
  j.send("input", frame(sessionId, { action: "manual", point: [440, -600], ended: true }, 3));
  j.send("ping", { nonce: "crossing" });
  await j.read("pong");
  time += 50;
  h.send("input", frame(sessionId, { action: "submit", questionId }, 4));
  expect((await maps(h, j)).questions.used).toEqual(["direction"]);
  for (const phone of [h, j]) {
    const { answers } = await phone.read("answers");
    expect(answers).toEqual([
      {
        id: questionId,
        card: "direction",
        direction: "North",
        at: time,
        yes: true,
        permanent: true,
        center: [368, 420],
      },
    ]);
  }
  j.send("input", frame(sessionId, { action: "ask", card: "street", phase: "chase" }, 4));
  const photo = (await maps(h, j)).questions.open;
  h.send("input",frame(sessionId,{action:"receipt",questionId:photo.id,delayMs:0},5));
  await maps(h,j);
  h.send("input", frame(sessionId, { action: "cantAnswer", questionId: photo.id }, 6));
  expect((await maps(h, j)).questions.declined).toEqual(photo);
  j.send("input", frame(sessionId, { action: "ask", card: "street", phase: "chase" }, 5));
  const retry = (await maps(h, j)).questions;
  expect(retry.declined).toBeUndefined();
  expect(retry.open.id).not.toBe(photo.id);
});

test.each([false, true])("Found permissions, rejection, confirmation and role swap, islands %s", async (islands) => {
  const { h, j, sessionId, token, seekerToken } = await synced(islands);
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/");
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
    .jpeg()
    .toBuffer();
  const put = (credential: string) =>
    fetch(path + "find", {
      method: "PUT",
      headers: { Authorization: "Bearer " + credential, "Content-Type": "image/jpeg" },
      body: new Uint8Array(data),
    });
  expect((await put(seekerToken)).status).toBe(409);
  h.send("input", frame(sessionId, { action: "manual", point: [368, 420], ended: true }, 3));
  await maps(h, j);
  expect((await put(token)).status).toBe(403);
  j.send("input", frame(sessionId, { action: "ask", card: "short", phase: "chase" }, 2));
  await j.error("invalidPayload");
  j.send("input", frame(sessionId, { action: "ask", card: "short", phase: "endgame" }, 2));
  const question = (await maps(h, j)).questions.open;
  expect((await put(seekerToken)).status).toBe(201);
  const { id } = (await maps(h, j)).find;
  expect((await put(seekerToken)).status).toBe(409);
  expect((await fetch(path + id, { headers: { Authorization: "Bearer " + token } })).status).toBe(
    200,
  );
  j.send("input", frame(sessionId, { action: "confirmFind", findId: id }, 3));
  await j.error("invalidPayload");
  h.send("input", frame(sessionId, { action: "rejectFind", findId: id }, 4));
  expect(await maps(h, j)).toMatchObject({
    status: "playing",
    find: { status: "rejected" },
    questions: { open: question },
  });
  expect(images.size).toBe(0);
  expect((await put(seekerToken)).status).toBe(201);
  const second = (await maps(h, j)).find;
  h.send("input", frame(sessionId, { action: "confirmFind", findId: id }, 5));
  await h.error("invalidPayload");
  h.send("input", frame(sessionId, { action: "confirmFind", findId: second.id }, 6));
  expect(await maps(h, j)).toMatchObject({ status: "complete", sharing: true });
  expect(images.size).toBe(0);
  j.send("input", frame(sessionId, { action: "nextRound" }, 3));
  const a = await h.read("state"),
    b = await j.read("state");
  expect(a).toMatchObject({
    role: "seeker",
    roundId: 2,
    payload: { status: "waiting", sharing: true, accepted: 6 },
  });
  expect(a.payload).not.toHaveProperty("seeker");
  for (const { payload } of [a, b]) {
    expect(payload.hide).toEqual(gameRules);
    expect(payload.phase).toBe("chase");
    expect(!!payload.islandMask).toBe(islands);
  }
  expect(b).toMatchObject({
    role: "host",
    roundId: 2,
    payload: { accepted: 3, questions: { used: [] } },
  });
  h.send("input", frame(sessionId, { action: "nextRound" }, 7));
  await h.error("wrongRound");
  j.send("input", frame(sessionId, { action: "start" }, 4, 2));
  expect((await maps(j, h)).status).toBe("playing");
  h.socket.terminate();
  await j.read("peerStatus");
  const resumed = await phone();
  resumed.send("resume", { sessionId, token, protocolVersion: 1 });
  await resumed.error("updateRequired");
  resumed.send("resume", { sessionId, token });
  expect(await resumed.read("resumed")).toMatchObject({ role: "seeker", nextSeq: 7 });
  expect((await j.read("peerStatus")).connected).toBe(true);
  expect((await maps(j, resumed)).phase).toBe("chase");
});

test("a late find upload cannot attach to the next round", async () => {
  const { h, j, sessionId, seekerToken } = await synced();
  h.send("input", frame(sessionId, { action: "manual", point: [368, 420], ended: true }, 3));
  await maps(h, j);
  const gate = Promise.withResolvers<void>();
  holdUpload = gate.promise;
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/find");
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } })
    .jpeg()
    .toBuffer();
  const upload = fetch(path, {
    method: "PUT",
    body: new Uint8Array(bytes),
    headers: { Authorization: "Bearer " + seekerToken, "Content-Type": "image/jpeg" },
  });
  try {
    await vi.waitFor(() => expect(images.size).toBe(1));
    h.send("input", frame(sessionId, { action: "reset" }, 4));
    await maps(h, j);
    h.send("input", frame(sessionId, { action: "start" }, 5, 2));
    await maps(h, j);
    h.send("input", frame(sessionId, { action: "manual", point: [368, 420], ended: true }, 6, 2));
    expect((await maps(h, j)).find).toBeUndefined();
  } finally {
    gate.resolve();
  }
  expect((await upload).status).toBe(409);
  expect(images.size).toBe(0);
});

test("names and game ownership survive swaps, active time includes rejected reviews", async () => {
  const h = await phone(),
    j = await phone();
  h.send("create", { name: " Riley " });
  const { code, sessionId, token } = await h.read("created");
  j.send("join", { code, name: "   " });
  await h.read("paired");
  const guest = await j.read("paired");
  const start = (await maps(h, j)).score;
  expect(start.players).toEqual([
    { id: 1, name: "Riley", seconds: 0 },
    { id: 2, name: "Player-2", seconds: 0 },
  ]);
  let round = 1;
  const seq = new Map([
    [h, 1],
    [j, 1],
  ]);
  function send(p: Phone, action: string, extra = {}) {
    const n = seq.get(p)!;
    p.send("input", frame(sessionId, { action, ...extra }, n, round));
    seq.set(p, n + 1);
  }
  const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } })
    .jpeg()
    .toBuffer();
  const find = (key: string) =>
    fetch(
      url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/" + round + "/find"),
      {
        method: "PUT",
        headers: { Authorization: "Bearer " + key, "Content-Type": "image/jpeg" },
        body: new Uint8Array(jpeg),
      },
    );
  for (const p of [h, j]) {
    send(p, "source", manual);
    await maps(h, j);
  }
  time += 5000;
  send(h, "start");
  await maps(h, j);
  send(h, "endGame");
  await h.error("invalidPayload");
  time += 2800;
  send(h, "manual", { point: [368, 420], ended: true });
  await maps(h, j);
  expect((await find(guest.token)).status).toBe(201);
  const first = await maps(h, j);
  time += 3400;
  send(h, "rejectFind", { findId: first.find.id });
  expect((await maps(h, j)).score.players[0].seconds).toBe(6);
  const wait = Promise.withResolvers<void>();
  holdUpload = wait.promise;
  const uploading = find(guest.token);
  while (!images.size) await new Promise((r) => setTimeout(r, 5));
  time += 3000;
  wait.resolve();
  expect((await uploading).status).toBe(201);
  const second = await maps(h, j);
  time += 10000;
  send(h, "confirmFind", { findId: second.find.id });
  expect((await maps(h, j)).score.players[0].seconds).toBe(6);
  send(j, "endGame");
  await j.error("unauthorized");
  send(j, "nextRound");
  round++;
  expect((await maps(j, h)).score).toMatchObject({ me: 2, hider: 2, round: 2 });
  send(j, "start");
  await maps(j, h);
  time += 6900;
  send(j, "manual", { point: [368, 420], ended: true });
  await maps(j, h);
  expect((await find(token)).status).toBe(201);
  const third = await maps(j, h);
  send(j, "confirmFind", { findId: third.find.id });
  await maps(j, h);
  send(j, "endGame");
  await j.error("unauthorized");
  send(h, "endGame");
  const result = await h.read("ended");
  expect(result.reason).toBe("finished");
  expect(result.score.me).toBe(1);
  expect(result.score.players.map((p: { seconds: number }) => p.seconds)).toEqual([6, 6]);
  expect((await j.read("ended")).score).toEqual({ ...result.score, me: 2 });
});

test("paired head start blocks early Found without interrupting scoring", async () => {
  const { h, j, sessionId, seekerToken } = await pair();
  h.send("input", frame(sessionId, { action: "headStart", minutes: 1 }));
  expect((await maps(h, j)).headStartMinutes).toBe(1);
  h.send("input", frame(sessionId, manual, 2));
  await maps(h, j);
  j.send("input", frame(sessionId, manual));
  expect((await maps(h, j)).tooFar).toBe(true);
  h.send("input", frame(sessionId, { action: "start" }, 3));
  expect((await maps(h, j)).preparing).toBe(true);
  j.send("input", frame(sessionId, { action: "manual", point: [-440, -460], ended: true }, 2));
  expect((await maps(h, j)).headStart.seconds).toBe(60);
  const path = url.replace("ws:", "http:").replace("/relay", "/photos/" + sessionId + "/1/find");
  const response = await fetch(path, {
    method: "PUT",
    headers: { Authorization: "Bearer " + seekerToken, "Content-Type": "image/jpeg" },
    body: new Uint8Array([1]),
  });
  expect(response.status).toBe(409);
  time += 5000;
  vi.advanceTimersByTime(50);
  const state = await maps(h, j);
  expect(state.headStart.seconds).toBe(55);
  expect(state.score.players[0].seconds).toBe(5);
});

test("rejects invalid island and Hide settings and accepts valid settings", async () => {
  const h = await phone();
  const islands = { perMinute: 12, variation: 10, protectionFt: 250 };
  h.send("create", { islands: { ...islands, perMinute: 13 } });
  await h.error("invalidMessage");
  h.send("create", { islands, hide: {} });
  await h.error("invalidMessage");
  h.send("create", { islands });
  await h.read("created");
});

test("old clients cannot create, consume an invite or resume", async () => {
  const h = await phone();
  const j = await phone();
  for (const protocolVersion of [undefined, 1, 2]) {
    h.send("create", { protocolVersion });
    await h.error("updateRequired");
    j.send("resume", { protocolVersion, sessionId: "old", token: "old" });
    await j.error("updateRequired");
  }
  for (const hide of [undefined, null]) {
    h.send("create", { hide });
    await h.error("invalidMessage");
  }
  h.send("create");
  const { code } = await h.read("created");
  for (const protocolVersion of [undefined, 1, 2]) {
    j.send("join", { protocolVersion, code });
    await j.error("updateRequired");
  }
  j.send("join", { code });
  await j.read("paired");
  await h.read("paired");
  await maps(h, j);
});

test("consent precedes invite use and only the host can open location sharing", async () => {
  const h = await phone(), j = await phone();
  for (const consent of [false, undefined]) {
    h.send("create", { consent });
    await h.error("invalidMessage");
  }
  h.send("create");
  const { sessionId, code, token } = await h.read("created");
  for (const consent of [false, undefined]) {
    j.send("join", { code, consent });
    await j.error("invalidMessage");
  }
  j.send("join", { code });
  const { leaveToken } = await h.read("paired");
  await j.read("paired");
  const lobby = await maps(h, j);
  expect(lobby.sharing).toBe(false);
  for (const key of ["own", "seeker", "center", "waitingCircle"])
    expect(lobby).not.toHaveProperty(key);
  for (const action of ["gps", "manual", "area", "track"]) {
    h.send("input", frame(sessionId, { action }));
    await h.error("notReady");
  }
  j.send("input", frame(sessionId, { action: "start" }));
  await j.error("unauthorized");
  h.send("input", frame(sessionId, { action: "start" }));
  expect(await maps(h, j)).toMatchObject({ sharing: true, preparing: true, status: "waiting" });
  h.socket.terminate();
  await j.read("peerStatus");
  const retry = await phone();
  retry.send("resume", { sessionId, token: leaveToken });
  await retry.error("invalidResume");
  retry.send("cancelGame", { sessionId, token: leaveToken });
  await j.read("ended");
  await retry.read("ended");
  retry.send("cancelGame", { sessionId, token: leaveToken });
  await retry.read("ended");
  retry.send("resume", { sessionId, token });
  await retry.error("invalidResume");
});

test("cache inspection and cleanup require admin access and a current preview", async () => {
  expect((await admin(undefined, "cache")).status).toBe(401);
  expect((await admin({ preview: "old" }, "cache/clear")).status).toBe(401);
  const cookie = await login();
  expect(await (await admin(undefined, "cache", cookie)).json()).toEqual({ configured: false });
  expect((await admin({}, "cache/clear", cookie)).status).toBe(400);
  expect((await admin({ preview: "old" }, "cache/clear", cookie)).status).toBe(409);
});
