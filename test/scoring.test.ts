import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { Game } from "../src/game.js";
import { expect, test } from "vitest";
import { Scoring } from "../src/scoring.js";

test("fractional hiding time carries over before whole-second ranking", () => {
  const score = new Scoring();
  score.confirm(1999);
  score.round++;
  score.confirm(1001);
  score.round++;
  expect(score.board(0).players.map((p) => p.seconds)).toEqual([1, 1]);
  expect(score.board(1).players.map((p) => p.seconds)).toEqual([2, 1]);
  expect(new Scoring().board(0).players.map((p) => p.seconds)).toEqual([0, 0]);
});

test("a rejected or failed Found submission releases the entire active interval", () => {
  const score = new Scoring();
  score.freeze(1900);
  expect(score.board(8900).players[0]?.seconds).toBe(1);
  score.release();
  expect(score.board(8900).players[0]?.seconds).toBe(8);
  score.freeze(9200);
  score.confirm(14000);
  expect(score.board(0).players[0]?.seconds).toBe(9);
});

test("the original host can finish after one turn and test resets do not swap players", () => {
  const game = new Game(gameRules);
  const input = (action: string, seq: number) =>
    game.accept(
      "host",
      { type: "input", sessionId: "test", roundId: game.roundId, seq, payload: { action } },
      0,
    );
  expect(input("reset", 1)).toBeUndefined();
  expect(game.board.round).toBe(1);
  expect(game.board.hider).toBe(1);
  game.status = "complete";
  expect(input("endGame", 2)).toBeUndefined();
});

test("history preserves receipt time, fractional carry and an interrupted round", () => {
  const score = new Scoring();
  expect(score.history(0, 100).rounds).toEqual([]);
  score.start(100);
  score.freeze(1999.75, 2099.75);
  score.confirm(4000, 4100);
  score.round++;
  score.start(5000);
  score.freeze(1200, 6200);
  score.release();
  score.confirm(2200, 7200);
  score.round++;
  score.start(8000);
  const history = score.history(1000.5, 9000.5);
  expect(history.rounds).toEqual([
    { number: 1, hider: 1, started: 100, ended: 2099.75, hidingMs: 1999, outcome: "completed" },
    { number: 2, hider: 2, started: 5000, ended: 7200, hidingMs: 2200, outcome: "completed" },
    { number: 3, hider: 1, started: 8000, ended: 9000.5, hidingMs: 1001, outcome: "interrupted" },
  ]);
  expect(history.players).toEqual([
    { id: 1, hidingMs: 3000 },
    { id: 2, hidingMs: 2200 },
  ]);
  expect(score.board(1000.5).players.map((p) => p.seconds)).toEqual([3, 2]);
});

test("history excludes pauses and unstarted turns", () => {
  const game = new Game(gameRules);
  const input = (action: string, now: number, extra = {}) =>
    expect(
      game.accept(
        "host",
        {
          type: "input",
          sessionId: "s",
          roundId: game.roundId,
          seq: game.next.host,
          payload: { action, ...extra },
        },
        now,
      ),
    ).toBeUndefined();
  for (const player of Object.values(game.players)) {
    player.source = "Manual";
    player.issue = null;
  }
  game.engine.host = [0, 0];
  game.engine.seeker = [2000, 0];
  input("headStart", 100, { minutes: 0 });
  input("start", 100);
  input("pause", 1100);
  input("continue", 6100);
  game.tick(7100);
  game.scoring.freeze(game.questions.elapsedMs, 7100);
  game.find = { id: "f", status: "pending" };
  input("confirmFind", 8100, { findId: "f" });
  input("nextRound", 8200);
  expect(game.scoring.history(game.questions.elapsedMs, 8500).rounds).toEqual([
    { number: 1, hider: 1, started: 100, ended: 7100, hidingMs: 2000, outcome: "completed" },
  ]);
});
