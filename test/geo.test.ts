// import { describe, expect, it } from "vitest";
// import {
//   applyAnswerRegion,
//   circleGeometry,
//   coordinateInAllCircles,
//   emptyRegionSnapshot,
//   halfPlaneGeometries,
//   shrinkRadiusFromNearestDistance,
// } from "../src/domain/geo.js";
// import type { Coordinate, LockedHidingCircle } from "../src/domain/types.js";

// describe("geospatial rules", () => {
//   const start: Coordinate = { latitude: 39.7528, longitude: -104.9992 };

//   it("matches the hider shrink curve", () => {
//     expect(shrinkRadiusFromNearestDistance(6000)).toBe(5000);
//     expect(shrinkRadiusFromNearestDistance(5000)).toBe(5000);
//     expect(shrinkRadiusFromNearestDistance(1000)).toBe(1000);
//     expect(shrinkRadiusFromNearestDistance(100)).toBe(3);
//     expect(shrinkRadiusFromNearestDistance(50)).toBe(3);
//   });

//   it("checks stacked-circle containment", () => {
//     const circles: LockedHidingCircle[] = [
//       { center: start, radius_m: 5000, locked_at: "2026-03-28T14:00:00.000Z", kind: "base" },
//       { center: start, radius_m: 250, locked_at: "2026-03-28T14:10:00.000Z", kind: "shrink" },
//     ];

//     expect(coordinateInAllCircles(start, circles)).toBe(true);
//     expect(coordinateInAllCircles({ latitude: 40, longitude: -105 }, circles)).toBe(false);
//   });

//   it("updates remaining and excluded regions when a question is answered", () => {
//     const snapshot = emptyRegionSnapshot("2026-03-28T14:00:00.000Z", start, 5000);
//     const split = halfPlaneGeometries(snapshot.play_area, "east-west");
//     const next = applyAnswerRegion(snapshot, split.yes, "2026-03-28T14:05:00.000Z");

//     expect(next.version).toBe(snapshot.version + 1);
//     expect(next.remaining_regions.length).toBeGreaterThan(0);
//     expect(next.excluded_regions.length).toBeGreaterThan(0);
//   });

//   it("creates polygonal circle geometry", () => {
//     expect(circleGeometry(start, 100).type).toBe("Polygon");
//   });
// });
