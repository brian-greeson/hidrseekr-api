import { expect, test } from "vitest";
import { Game } from "../src/game.js";
import { foot, minimum } from "../src/geometry.js";

function round() {
  const game = new Game();
  const send = (role: "host" | "seeker", payload: object, now = 0) =>
    game.accept(
      role,
      { type: "input", sessionId: "test", roundId: 1, seq: game.next[role], payload },
      now,
    );
  for (const role of ["host", "seeker"] as const)
    expect(send(role, { action: "source", source: "Manual" })).toBeUndefined();
  expect(send("host", { action: "headStart", minutes: 0 })).toBeUndefined();
  expect(send("host", { action: "start" })).toBeUndefined();
  return { game, send, q: game.questions, g: game.engine };
}

test("one shared direction use, private live preview and immutable answer-time reference", () => {
  const { game, send, q, g } = round();
  const ask = { action: "ask", card: "direction", axis: "North", phase: "chase" };
  expect(send("host", ask)).toBeTruthy();
  expect(send("seeker", ask)).toBeUndefined();
  expect(send("seeker", ask)).toBeTruthy();
  game.publish(0, "test", (role, frame) => {
    if (role === "seeker") expect(frame.payload).not.toHaveProperty("preview");
    else expect(frame.payload).toHaveProperty("preview", true);
  });
  const answer = { action: "submit", questionId: q.open!.id };
  send("seeker", { action: "manual", point: [500, -600], ended: true });
  expect(q.preview(g)).toBe(false);
  expect(send("host", answer)).toBeUndefined();
  expect(send("host", answer)).toBeTruthy();
  expect(send("seeker", { ...ask, axis: "East" })).toBeTruthy();
  send("seeker", { action: "manual", point: [500, 200], ended: true });
  expect(q.history[0]).toMatchObject({ yes: false, center: [500, -600] });
});

test("distance uses inclusive thresholds and fresh Endgame deck", () => {
  const { q, g } = round();
  for (const [phase, feet] of [
    ["Chase", 1320],
    ["Endgame", 50],
  ] as const) {
    g.select(phase);
    q.sync(g);
    for (const card of ["short", "long"]) {
      expect(q.ask(card)).toBe(true);
      const radius = feet * foot * (card === "short" ? 1 : 2);
      expect(q.open?.radiusM).toBeCloseTo(radius);
      g.host = [0, 0];
      g.seeker = [radius, 0];
      expect(q.preview(g)).toBe(true);
      g.seeker = [radius + 0.001, 0];
      expect(q.preview(g)).toBe(false);
      q.answer(g, q.open!.id, "submit", 0);
      expect(q.ask(card)).toBe(false);
    }
  }
  expect(q.history).toHaveLength(4);
});

test("pause freezes deadline, overdue blocks movement credit, contact cancels and starts clear", () => {
  const { game, send, q, g } = round();
  g.settings.permanentShrink = false;
  q.ask("short");
  const old = q.open!.id;
  send("host", { action: "pause" }, 1000);
  send("host", { action: "continue" }, 61000);
  expect(q.state().remaining).toBe(299);
  game.tick(359000);
  expect(g.overdue).toBe(false);
  game.tick(360000);
  expect(g.overdue).toBe(true);
  const before = g.radius;
  send("host", { action: "manual", point: [0, 0], ended: false }, 360050);
  expect(g.radius).toBeLessThanOrEqual(before);
  send("seeker", { action: "manual", point: [0, 0], ended: true }, 360100);
  expect(g.radius).toBe(g.limit);
  expect(g.zone).toBeTruthy();
  expect(q.open).toBeUndefined();
  expect(g.overdue).toBe(false);
  expect(q.ask("short")).toBe(true);
  expect(q.answer(g, old, "submit", 360100)).toBe(false);
  game.tick(661100);
  expect(g.radius).toBeLessThan(g.limit);
  expect(g.radius).toBeGreaterThanOrEqual(minimum);
  const radius = g.radius;
  q.answer(g, q.open!.id, "submit", 661100);
  expect(g.radius).toBe(radius);
  expect(g.overdue).toBe(false);
});

test("photo cooldowns are independent, can't answer releases immediately", () => {
  const { q, g } = round();
  q.ask("random");
  const id = q.open!.id;
  expect(["North", "East", "South", "West"]).toContain(q.open?.direction);
  expect(q.answer(g, id, "submit", 0)).toBe(false);
  q.answer(g, id, "cantAnswer", 0);
  expect(q.ask("random")).toBe(true);
  q.answer(g, q.open!.id, "photo", 0);
  expect(q.ask("random")).toBe(false);
  expect(q.ask("feet")).toBe(true);
  q.answer(g, q.open!.id, "cantAnswer", 0);
  q.elapsedMs = 299_990;
  expect(q.ask("random")).toBe(false);
  q.elapsedMs = 300_000;
  expect(q.ask("random")).toBe(true);
});

test("five-minute deadline and photo cooldown expire exactly across short ticks and pauses", () => {
  const { game, send, q, g } = round();
  q.ask("street");
  q.answer(g, q.open!.id, "photo", 0);
  q.ask("short");
  for (let t = 100; t <= 100_000; t += 100) game.tick(t);
  expect(send("host", { action: "pause" }, 100_000)).toBeUndefined();
  game.tick(160_000);
  expect(q.state()).toMatchObject({ remaining: 200, cooldown: { street: 200 } });
  expect(send("host", { action: "continue" }, 160_000)).toBeUndefined();
  for (let t = 160_100; t < 360_000; t += 100) game.tick(t);
  expect(q.state()).toMatchObject({ remaining: 1, cooldown: { street: 1 } });
  game.tick(360_000);
  expect(q.state().remaining).toBe(0);
  expect(q.state().cooldown).toEqual({});
  expect(g.overdue).toBe(true);
  q.answer(g, q.open!.id, "cantAnswer", 360_000);
  expect(g.overdue).toBe(false);
  expect(q.ask("street")).toBe(true);
});

test("only time beyond the deadline shrinks a moving hider's clear area", () => {
  const { game, send, q, g } = round();
  send("host", { action: "phase", mode: "Chase" });
  send("host", { action: "source", source: "Auto" });
  q.ask("long");
  g.settings.permanentShrink = false;
  game.tick(299_900);
  const before = g.radius;
  game.tick(300_100);
  expect(before - g.radius).toBeCloseTo(g.settings.initialClosing * 0.1, 1);
  const reduced = g.radius;
  q.answer(g, q.open!.id, "submit", 300_100);
  expect(g.radius).toBe(reduced);
  game.tick(300_300);
  expect(g.radius).toBeGreaterThan(reduced);
});

test("a distance preview flips immediately without delaying the next public map frame", () => {
  const { game, send } = round();
  const frames: string[] = [];
  function publish(time: number) {
    game.publish(time, "test", (role, frame) => {
      const payload = frame.payload as { preview?: boolean };
      frames.push(role + ":" + String(payload.preview));
    });
    return frames.splice(0);
  }
  send("seeker", { action: "ask", phase: "chase", card: "short" });
  expect(publish(0)).toEqual(["host:false", "seeker:undefined"]);
  send("seeker", { action: "manual", point: [-200, -460], ended: true }, 100);
  expect(publish(100)).toEqual(["host:true"]);
  send("seeker", { action: "manual", point: [-150, -460], ended: true }, 150);
  expect(publish(150)).toEqual([]);
  expect(publish(250)).toEqual(["host:true", "seeker:undefined"]);
});

test("answer exclusions stay fixed through movement, Endgame and resync", () => {
  const { game, send, q, g } = round();
  expect(g.settings.permanentQuestions).toBe(true);
  g.seeker = [0, 0];
  g.host = [200, -100];
  for (const card of ["short", "direction"]) {
    expect(q.ask(card, "North")).toBe(true);
    expect(q.answer(g, q.open!.id, "submit", 0)).toBe(true);
  }
  g.move(false, [600, 600]);
  g.move(true, [250, -100]);
  expect(g.host).toEqual([250, -100]);
  for (const p of [
    [200, 10],
    [450, -100],
  ] as const) {
    g.move(true, [...p]);
    expect(g.blocked).toBe(true);
    expect(g.host).toEqual([250, -100]);
  }
  game.tick(1000);
  const outline = g.points;
  g.select("Endgame");
  g.move(true, [200, 10]);
  expect(g.blocked).toBe(true);
  const frames: string[] = [];
  game.publish(
    1000,
    "test",
    (role, frame) => {
      if (frame.type === "state") {
        expect(frame.payload).toMatchObject({ fixedOutline: outline, permanentQuestions: true });
        frames.push(role);
      }
    },
    true,
  );
  expect(frames).toHaveLength(2);
  expect(
    send("host", { action: "tune", settings: { ...g.settings, permanentQuestions: false } }, 1000),
  ).toBeUndefined();
  g.move(true, [200, 10]);
  expect(g.blocked).toBe(false);
  expect(g.fixedOutline).toEqual(outline);
});

test("negative distance excludes the disk, including crossings, unless disabled", () => {
  for (const enabled of [true, false]) {
    const { g, q } = round();
    g.settings.permanentQuestions = enabled;
    g.select("Chase");
    g.seeker = [0, 0];
    g.host = [-500, 0];
    q.ask("short");
    q.answer(g, q.open!.id, "submit", 0);
    expect(q.history[0]?.yes).toBe(false);
    g.move(true, [500, 0]);
    expect(g.blocked).toBe(enabled);
    expect(g.host[0]).toBe(enabled ? -500 : 500);
  }
});
