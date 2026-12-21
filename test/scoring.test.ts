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
  const game = new Game();
  const input = (action: string, seq: number) =>
    game.accept("host", { type: "input", sessionId: "test", roundId: game.roundId, seq, payload: { action } }, 0);
  expect(input("reset", 1)).toBeUndefined();
  expect(game.board.round).toBe(1);
  expect(game.board.hider).toBe(1);
  game.status = "complete";
  expect(input("endGame", 2)).toBeUndefined();
});
