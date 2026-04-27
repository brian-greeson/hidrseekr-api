// import { describe, expect, it } from "vitest";

// describe("game rule validation", () => {
//   it("accepts valid writable rules and appends readonly defaults", () => {
//     const rules = gameRulesWriteSchema.parse({
//       game_duration_sec: 900,
//       hide_duration_sec: 120,
//       round_duration_sec: 1800,
//       max_hide_distance_from_start_m: 10000,
//       allowed_transport_modes: ["foot", "transit"],
//       hider_inventory_slots: 3,
//     });

//     expect(completeRules(rules)).toMatchObject({
//       game_duration_sec: 900,
//       start_zone_radius_m: 100,
//       initial_hider_radius_m: 5000,
//       min_hider_radius_m: 3,
//       warning_countdown_sec: 10,
//       find_confirmation_radius_m: 25,
//     });
//   });

//   it("rejects duplicate transport modes", () => {
//     expect(() =>
//       gameRulesWriteSchema.parse({
//         game_duration_sec: 900,
//         hide_duration_sec: 120,
//         round_duration_sec: 1800,
//         max_hide_distance_from_start_m: 10000,
//         allowed_transport_modes: ["foot", "foot"],
//         hider_inventory_slots: 3,
//       }),
//     ).toThrow();
//   });
// });
