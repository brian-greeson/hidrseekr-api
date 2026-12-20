// Synthetic load only. Generate a serpentine trail and keep all games active.
import { Game } from "../dist/src/game.js";
const games = Array.from({ length: 64 }, () => new Game());
const initial = process.memoryUsage().heapUsed;
for (const game of games) {
  const g = game.engine;
  g.mode = "Chase";
  for (let i = 0; i < 4000; i++) {
    const row = Math.floor(i / 100);
    const x = i % 100;
    g.move(true, [(row % 2 ? 99 - x : x) * 14 - 700, row * 30 - 600 + Math.sin(x)]);
  }
  g.stop();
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
  segmentsPerGame: games[0].engine.trail.segments.length,
  heapDeltaMB: (prepared - initial) / 1e6,
  snapshots: count,
  p95Ms: frames[189],
  maxMs: frames.at(-1),
});
