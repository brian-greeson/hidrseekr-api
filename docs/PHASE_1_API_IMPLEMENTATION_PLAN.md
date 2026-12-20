# Phase 1 game server

The [server game plan](../../SERVER_GAME_PLAN.md) supersedes the forwarding-only prototype. Use [the current contract](RELAY.md) and [field checks](../../TWO_PHONE_TEST_PLAN.md).

- Pairing, expiry, connection limits and role binding live in relay.ts and sessions.ts.
- game.ts validates input, owns the clock and builds separate player and admin views.
- engine.ts, geometry.ts and trail.ts implement the rules and GPS estimation. The offline Swift playground supplies deterministic reference cases.
- History is optional. Initialize a clean schema explicitly from Admin. Active play and trails stay in memory.
- Ship the matching iOS and API builds together. Verify health and a real two-client game after deployment. Local results do not establish outdoor performance.
