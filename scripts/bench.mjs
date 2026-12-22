import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
// Measure paired sessions moving at zero Move Time.
import { Game } from "../dist/src/game.js";
const games = Array.from({ length: 64 }, () => new Game(gameRules));
const initial = process.memoryUsage().heapUsed;
for (const game of games) {
  const g = game.engine;
  g.move(true, [-439, -460]);
  game.status = "playing";
  for (const p of Object.values(game.players)) {
    p.source = "Manual";
    p.issue = null;
  }
}
const prepared = process.memoryUsage().heapUsed;
const frames = [];
let count = 0;
for (let tick = 1; tick <= 200; tick++) {
  const start = performance.now();
  for (const game of games) {
    game.tick(tick * 50);
    game.publish(tick * 50, "test", (_, m) => {
      JSON.stringify(m);
      count++;
    });
  }
  frames.push(performance.now() - start);
}
frames.sort((a, b) => a - b);
console.log({
  games: games.length,
  heapDeltaMB: (prepared - initial) / 1e6,
  snapshots: count,
  p95Ms: frames[189],
  maxMs: frames.at(-1),
});
