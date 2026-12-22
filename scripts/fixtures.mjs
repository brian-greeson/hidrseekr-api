import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { Game } from "../dist/src/game.js";
import { writeFileSync } from "node:fs";
const g = new Game(gameRules);
g.headStartMinutes = 0;
const sessionId = "example";
const examples = { created: { type: "created", sessionId, token: "sample", code: "004201" } };
g.publish(0, sessionId, (role, message) => (examples[role] = message), true);
for (const role of ["host", "seeker"]) {
  const input = {
    type: "input",
    sessionId,
    roundId: 1,
    seq: 1,
    payload: {
      action: "gps",
      coordinate: [45.52, role === "host" ? -122.62 : -122.616],
      capturedMs: 1735000000000,
      ageMs: 25,
      accuracyM: 4,
      speedMps: 0,
    },
  };
  examples[role + "GPS"] = input;
  if (g.accept(role, input, 100)) throw Error("Bad fixture");
}
g.publish(100, sessionId, (role, message) => (examples[role + "Ready"] = message), true);
writeFileSync("docs/fixtures/relay.json", JSON.stringify(examples, null, 2) + "\n");
const { project } = await import("../dist/src/geometry.js");
const projections = [];
for (const lat of [0, 45.52, 65, 80, -32]) {
  const center = [lat, 179.999];
  for (const east of [-804, 804])
    for (const south of [-804, 804]) {
      const lon = center[1] + east / (111300 * Math.cos((lat * Math.PI) / 180));
      const fix = [lat - south / 111300, lon > 180 ? lon - 360 : lon];
      projections.push({ center, fix, local: project(center, fix) });
    }
}
writeFileSync("docs/fixtures/projection.json", JSON.stringify(projections, null, 2) + "\n");
