import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import rules from "../docs/fixtures/rules.json" with { type: "json" };
import { Game, type Message } from "../src/game.js";
import { Session, Sessions, type Summary } from "../src/sessions.js";
import { Recovery, absenceMs, decode, snapshot } from "../src/recovery.js";
import { returnDistance } from "../src/return.js";
import { half } from "../src/geometry.js";
import { Islands } from "../src/islands.js";
import type { Client } from "../src/relay.js";

function phone() {
  const messages: Message[] = [];
  const client = {
    open: true,
    ip: "local",
    transit: 0,
    send: (m: Message) => messages.push(m),
    error: (code: string) => messages.push({ type: "error", code }),
    socket: { close() {} },
  } as unknown as Client;
  return { client, messages };
}
function pair(s: Sessions) {
  const host = phone(),
    seeker = phone();
  s.handle(host.client, { type: "create", protocolVersion: 3, consent: true, hide: rules }, 0);
  const game = host.client.session!;
  s.handle(seeker.client, { type: "join", protocolVersion: 3, consent: true, code: game.code }, 0);
  return { host, seeker, game };
}

test("second phone starts a strict four-hour deadline and either resume resets it", () => {
  let now = 0;
  const archive = vi.fn();
  const sessions = new Sessions(() => now, archive);
  const { game, host, seeker } = pair(sessions);
  sessions.disconnect(host.client, now);
  sessions.expire((now += absenceMs + 1));
  expect(sessions.photoSession(game.id)).toBe(game);
  sessions.disconnect(seeker.client, now);
  sessions.handle(
    host.client,
    { type: "resume", protocolVersion: 3, sessionId: game.id, token: game.tokens.host },
    (now += absenceMs),
  );
  expect(game.host).toBe(host.client);
  expect(game.deadline).toBeUndefined();
  sessions.disconnect(host.client, (now += 5000));
  sessions.expire((now += absenceMs));
  expect(archive).not.toHaveBeenCalled();
  sessions.expire(++now);
  expect(archive).toHaveBeenCalledOnce();
  expect(sessions.photoSession(game.id)).toBeUndefined();
});

function live() {
  const g = new Game(rules);
  g.requireReceipt = true;
  g.headStartMinutes = 0;
  g.center = [0, 0];
  const send = (payload: Message, at: number, role: "host" | "seeker" = "host") =>
    g.accept(role, { type: "input", sessionId: "id", roundId: 1, seq: g.next[role], payload }, at);
  for (const role of ["host", "seeker"] as const) {
    g.players[role].issue = null;
    g.players[role].sampleAt = 0;
  }
  expect(send({ action: "start" }, 0)).toBeUndefined();
  return { g, send };
}

test("delayed delivery preserves duration, retries and disconnection do not renew it", () => {
  const { g, send } = live();
  g.interrupt("host");
  expect(send({ action: "ask", phase: "chase", card: "short" }, 0, "seeker")).toBeUndefined();
  const questionId = g.questions.open!.id;
  g.tick(400000);
  expect(g.engine.freeMove).toBe(false);
  expect(g.questions.misses).toBe(0);
  const receipt = { action: "receipt", questionId, delayMs: 5000 };
  expect(send(receipt, 405000)).toBeUndefined();
  expect(g.engine.freeMove).toBe(true);
  send(receipt, 406000);
  expect(g.questions.state().remaining).toBe(294);
  g.interrupt("host");
  g.tick(700000);
  expect(g.questions.misses).toBe(1);
  expect(g.engine.freeMove).toBe(false);
  expect(g.questions.open).toBeUndefined();
});

function track(samples: number[], sentMs: number, longitude = 0, final = true) {
  return {
    action: "track",
    sentMs,
    final,
    samples: samples.map((captured) => ({
      coordinate: [0, longitude],
      accuracy: 2,
      captured,
      moving: 1000,
    })),
  };
}
test("six seconds moving, thirty stopped, seven moving, retried batch costs three seconds of shrink", () => {
  const { g, send } = live();
  g.engine.moveMs = 10000;
  g.interrupt("host");
  const packet = track(
    [1000, 2000, 3000, 4000, 5000, 6000, 37000, 38000, 39000, 40000, 41000, 42000, 43000],
    43000,
    0,
    false,
  );
  const reference = new Game(rules);
  reference.engine.spend(3000);
  expect(send(packet, 43000)).toBeUndefined();
  expect(g.engine.moveMs).toBe(0);
  expect(g.engine.radius).toBeCloseTo(reference.engine.radius);
  expect(send(packet, 43001)).toBeUndefined();
  expect(g.engine.radius).toBeCloseTo(reference.engine.radius);
});
test("return time uses nearest allowed point, including circles and exclusions", () => {
  const { g } = live();
  const e = g.engine;
  expect(returnDistance(e, [half + 152.4, 0]) / 2.2352).toBeCloseTo(68.18);
  e.questionLimits = [{ center: [0, 0], yes: false, radiusM: 100 }];
  expect(returnDistance(e, [20, 0])).toBeCloseTo(80);
  expect(returnDistance(e, [120, 0])).toBe(0);
  e.questionLimits.push({ center: [0, 0], yes: true, direction: "North" });
  expect(returnDistance(e, [0, 50])).toBeCloseTo(Math.hypot(100, 50));
});
test("second outage keeps original grace and GPS replay ends free movement at re-entry", () => {
  const { g, send } = live();
  g.engine.questionLimits = [{ center: [0, 0], yes: true, direction: "East" }];
  g.engine.moveMs = 10000;
  g.interrupt("host");
  send(track([1000], 1000, -0.001), 1000);
  const deadline = g.returnUntil;
  expect(deadline).toBeGreaterThan(49000);
  g.interrupt("host");
  send(track([5000], 5000, -0.0008), 5000);
  expect(g.returnUntil).toBe(deadline);
  g.interrupt("host");
  send(track([6000, 7000], 7000, 0.001), 7000);
  expect(g.returnUntil).toBe(0);
  expect(g.engine.moveMs).toBeCloseTo(8000);
});
test("restart preserves island bytes, deadlines, map geometry, scoring and question state", () => {
  const s = new Session(undefined, "", 1, rules);
  const g = s.game;
  g.engine.islands = new Islands({ variation: 10, protectionFt: 100, perMinute: 4 }, 33);
  g.engine.spend(10000);
  g.questions.ask("short", undefined, 5, g.engine.seeker, true);
  g.scoring.start(100);
  s.photos.set("id", "key");
  const restored = decode(snapshot(s, 200));
  expect(restored.photos.get("id")).toBe("key");
  expect(restored.game.engine.islands!.mask).toBe(g.engine.islands.mask);
  for (const engine of [g.engine, restored.game.engine]) engine.spend(500);
  expect(restored.game.engine.islands!.mask).toBe(g.engine.islands.mask);
  expect(restored.game.questions.receipt(g.questions.open!.id, 0)).toBe(true);
  expect(restored.game.board).toEqual(g.board);
});
test.runIf(process.env.TEST_VALKEY_URL)(
  "Valkey restart resumes, terminal checkpoint survives archive failure and is retried",
  async () => {
    const key = "hidrseekr:test:" + randomUUID();
    const connect = () => new Recovery(process.env.TEST_VALKEY_URL!, key);
    let store = connect();
    const failed = vi.fn(async () => false);
    let sessions = new Sessions(() => 100, failed, undefined, undefined, store);
    const { host, game } = pair(sessions);
    const id = game.id;
    try {
      await vi.waitFor(() => expect(host.messages.some((m) => m.type === "paired")).toBe(true));
      sessions.close();
      store = connect();
      sessions = new Sessions(() => 200, failed, undefined, undefined, store);
      await sessions.restore();
      const r = phone();
      sessions.handle(
        r.client,
        { type: "resume", protocolVersion: 3, sessionId: id, token: game.tokens.host },
        200,
      );
      await vi.waitFor(() => expect(r.messages.some((m) => m.type === "resumed")).toBe(true));
      sessions.handle(r.client, { type: "leave" }, 300);
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
      expect((await store.load())[0]?.archive?.id).toBe(id);
      sessions.close();
      const archived: Summary[] = [];
      store = connect();
      sessions = new Sessions(
        () => 400,
        async (s) => {
          archived.push(s);
          return true;
        },
        undefined,
        undefined,
        store,
      );
      await sessions.restore();
      expect(sessions.photoSession(id)).toBeUndefined();
      await vi.waitFor(async () => expect(await store.load()).toHaveLength(0));
      expect(archived.map((s) => s.id)).toEqual([id]);
    } finally {
      await store.remove(id);
      sessions.close();
    }
  },
);

test("session writes gate decisions but routine saves do not block map updates", async () => {
  const gate = Promise.withResolvers<void>();
  const store = { write: vi.fn(() => gate.promise) } as unknown as Recovery;
  const sessions = new Sessions(() => 0, undefined, undefined, undefined, store);
  const { host, game } = pair(sessions);
  expect(host.messages.map((m) => m.type)).toEqual(["created"]);
  gate.resolve();
  await vi.waitFor(() => expect(host.messages.map((m) => m.type)).toContain("paired"));
  const slow = Promise.withResolvers<void>();
  vi.mocked(store.write).mockReturnValue(slow.promise);
  const prior = host.messages.length;
  game.publish(1200, true);
  expect(host.messages.length).toBeGreaterThan(prior);
  slow.resolve();
});

test("question expiry splits replay correctly, repeated receipt preserves the original deadline", () => {
  const { g, send } = live();
  send({ action: "ask", phase: "chase", card: "direction", axis: "North" }, 0, "seeker");
  const id = g.questions.open!.id;
  send({ action: "receipt", questionId: id, delayMs: 0 }, 100);
  g.engine.moveMs = 10000;
  g.interrupt("host");
  send(track([299600, 300600, 301600], 301600), 301600);
  expect(g.questions.misses).toBe(1);
  expect(g.engine.moveMs).toBeCloseTo(8500);
});

test("an interruption spanning the return deadline cannot grant a second grace period", () => {
  const { g, send } = live();
  g.engine.questionLimits = [{ center: [0, 0], yes: true, direction: "East" }];
  g.engine.moveMs = 10000;
  g.interrupt("host");
  send(track([1000], 1000, -0.001), 1000);
  const deadline = g.returnUntil;
  g.interrupt("host");
  send(track([deadline - 500, deadline + 500], deadline + 500, -0.001), deadline + 500);
  expect(g.returnUntil).toBe(0);
  expect(g.engine.moveMs).toBeCloseTo(8500);
  expect(g.engine.blocked).toBe(true);
});

test("a completed round still exchanges live fixes without changing scores", () => {
  const sessions = new Sessions(() => 1000);
  const { game: session, host, seeker } = pair(sessions);
  const g = session.game;
  const input = (client: Client, seq: number, payload: Message) =>
    sessions.handle(client, { type: "input", sessionId: session.id, roundId: g.roundId, seq, payload }, 1000);
  input(host.client, 1, { action: "start" });
  expect(g.preparing).toBe(true);
  const fix = { action: "gps", coordinate: [45.52, -122.62], accuracyM: 4, ageMs: 0, capturedMs: 1000 };
  input(host.client, 2, fix);
  input(seeker.client, 1, fix);
  expect(g.status).toBe("playing");
  g.status = "complete";
  const scores = g.board.players;
  input(seeker.client, 2, { ...fix, capturedMs: 2000, coordinate: [45.5201, -122.62] });
  expect(g.players.seeker.captured).toBe(2000);
  expect(g.board.players).toEqual(scores);
  expect(g.status).toBe("complete");
  expect(decode(snapshot(session, 2000)).game.sharing).toBe(true);
  input(seeker.client, 3, { action: "nextRound" });
  expect(g.status).toBe("waiting");
  expect(g.sharing).toBe(true);
  input(host.client, 3, { ...fix, capturedMs: 3000 });
  expect(g.players.seeker.captured).toBe(3000);
  sessions.handle(host.client, { type: "leave" }, 3000);
  input(seeker.client, 4, { ...fix, capturedMs: 4000 });
  expect(seeker.messages.at(-1)).toMatchObject({ type: "error", code: "unauthorized" });
});

test.runIf(process.env.TEST_VALKEY_URL)(
  "manual cleanup protects active games and the 30-day boundary, then retries compact archives after restart",
  async () => {
    const key = "hidrseekr:test:" + randomUUID();
    const connect = () => new Recovery(process.env.TEST_VALKEY_URL!, key);
    let store = connect();
    let now = 1000;
    let sessions = new Sessions(() => now, async () => false, undefined, undefined, store);
    const first = pair(sessions).game;
    first.photos.set("test", "synthetic-photo");
    const recent = pair(sessions).game;
    const active = pair(sessions).game;
    try {
      sessions.stop(first.id);
      now++;
      sessions.stop(recent.id);
      await vi.waitFor(async () =>
        expect(await sessions.cacheStatus()).toMatchObject({ snapshots: 3, pending: 2 }),
      );
      now += 30 * 86400000 - 1;
      expect(await sessions.cacheStatus()).toMatchObject({ stale: 0 });
      now++;
      const view = await sessions.cacheStatus();
      if (!view.configured || !view.preview) throw Error("Missing cache preview");
      expect(view).toMatchObject({ stale: 1, games: [{ id: first.id, ended: 1000 }] });
      expect(JSON.stringify(view)).not.toContain(first.leaveToken);
      expect(await sessions.clearStale("outdated")).toBeUndefined();
      expect(await store.compact({ summary: (await store.load()).find(r => r.id === first.id)!.archive!, photoKeys: [] }, first.revision + 1)).toBe(false);
      expect(await sessions.clearStale(view.preview)).toEqual({ cleared: 1 });
      expect(await sessions.clearStale(view.preview)).toBeUndefined();
      expect(await sessions.cacheStatus()).toMatchObject({ stale: 0, snapshots: 2, pending: 2 });
      expect((await store.load()).map((r) => r.id).sort()).toEqual([recent.id, active.id].sort());
      const [job] = await store.loadArchives();
      expect(Object.keys(job!).sort()).toEqual(["photoKeys", "summary"]);
      expect(job!.photoKeys).toEqual(["synthetic-photo"]);
      expect(job!.summary.id).toBe(first.id);
      sessions.close();
      store = connect();
      const saved: string[] = [];
      const remove = vi.fn(async (_key: string) => {});
      sessions = new Sessions(() => now, async (s) => {
        saved.push(s.id);
        return true;
      }, { remove, put: async () => {}, get: async () => Buffer.alloc(0) }, undefined, store);
      await sessions.restore();
      await vi.waitFor(async () => expect(await store.loadArchives()).toEqual([]));
      expect(saved).toContain(first.id);
      expect(remove).toHaveBeenCalledWith("synthetic-photo");
    } finally {
      for (const game of [first, recent, active]) await store.remove(game.id);
      sessions.close();
    }
  },
);

test.runIf(process.env.TEST_VALKEY_URL)(
  "daily cleanup catches up, survives restarts, runs at UTC midnight and retries without overlapping manual cleanup",
  async () => {
    const { Redis } = await import("ioredis");
    const url = process.env.TEST_VALKEY_URL!;
    const key = "hidrseekr:test:" + randomUUID();
    const day = 86400000;
    let now = 40 * day + 1000;
    let store = new Recovery(url, key);
    const create = () => new Sessions(() => now, async () => false, undefined, undefined, store);
    let sessions = create();
    const seed = async (ended: number) => {
      const s = new Session(undefined, "", 0, rules);
      s.revision = 1;
      await store.write(s.id, 1, snapshot(s, ended, {
        id: s.id, started: ended - 1, ended, rounds: [], players: [],
        hostMessages: 1, seekerMessages: 1, reason: "left",
      }));
    };
    try {
      for (let i = 0; i < 51; i++) await seed(now - 31 * day);
      await seed(now - 30 * day);
      await sessions.restore();
      const before = await sessions.cacheStatus();
      expect(before).toMatchObject({ stale: 51, games: expect.any(Array) });
      expect(before.games).toHaveLength(50);
      sessions.tick(now);
      sessions.tick(now);
      expect(await sessions.clearStale(before.preview!)).toBeUndefined();
      await vi.waitFor(async () => expect(await sessions.cacheStatus()).toMatchObject({
        snapshots: 1, stale: 0, pending: 52, cleaning: false,
        lastCleanup: { at: now, cleared: 51, failed: false }, nextCleanup: 41 * day,
      }));
      expect(await store.loadArchives()).toHaveLength(51);
      sessions.close();
      now++;
      store = new Recovery(url, key);
      sessions = create();
      await sessions.restore();
      sessions.tick(now);
      expect(await sessions.cacheStatus()).toMatchObject({
        stale: 1, cleaning: false, lastCleanup: { cleared: 51 },
      });
      const compact = vi.spyOn(store, "compact").mockRejectedValueOnce(Error("interrupted"));
      now = 41 * day;
      sessions.tick(now);
      await vi.waitFor(async () => expect(await sessions.cacheStatus()).toMatchObject({
        stale: 1, lastCleanup: { failed: true, cleared: 0 }, nextCleanup: now + 3600000,
      }));
      sessions.tick(now + 3599999);
      expect(compact).toHaveBeenCalledTimes(1);
      now += 3600000;
      sessions.tick(now);
      await vi.waitFor(async () => expect(await sessions.cacheStatus()).toMatchObject({
        stale: 0, lastCleanup: { failed: false, cleared: 1 }, nextCleanup: 42 * day,
      }));
      expect(await store.loadArchives()).toHaveLength(52);
    } finally {
      sessions.close();
      const db = new Redis(url);
      try {
        await db.del(key, key + ":revision", key + ":archives", key + ":cleanup");
      } finally {
        db.disconnect();
      }
    }
  },
);
