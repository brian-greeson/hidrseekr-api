# HidrSeekr · Phase 1 API implementation plan

Build an in-memory WebSocket relay for the [two-phone field test](../../hidrseekr-ios/docs/TWO_PHONE_TEST_PLAN.md). Each session pairs one hider (host) and one seeker. The host runs the game and sends the public map geometry. The seeker sends its position. The API manages connections and validates messages.

## 1. Add the relay

- [x] Use the existing Node.js, TypeScript, Express and Vitest project. Add `ws` and its TypeScript definitions. Serve `/v1/relay` on the existing HTTP port. Preserve `GET /up`, `GET /v1/up` and JSON 404s.
- [x] Accept JSON text messages up to 32 KiB. Require `v: 1` and `type`. Reject unsupported versions, invalid fields, binary messages and unauthorized actions. Return stable error codes without echoing input.
- [x] Keep sessions in memory. Bound connections, message rates and outbound queues. Keep codes, tokens, coordinates and message bodies out of logs.

## 2. Pair the phones

- [x] Host sends `create`. Return `created` with a random session ID, private reconnect token and unique six-digit code valid for two minutes. Preserve leading zeros.
- [x] Seeker sends `join` with the code. Rate-limit attempts. Send `pending` to the seeker and `joinRequested` to the host with the same request ID. Allow one pending request for up to 30 seconds, limited by code expiry.
- [x] Only the host can `decide` on that request. Denial or withdrawal frees the slot. Approval consumes the code and sends each phone `paired` with its role, session ID, round 1 and next sequence 1. Give the seeker its own private token. Bind each role to its socket before forwarding game data.

## 3. Relay game messages

Each game message carries `v`, `type`, `sessionId`, `roundId`, `seq` and `payload`. Require increasing sequence numbers per sender across resets and reconnects. Reject mismatched sessions, stale rounds and wrong-role messages. Validate before advancing counters.

| Type | Sender | Payload |
| --- | --- | --- |
| `outline` | Host | `phase` (chase/endgame), `status` (waiting/playing/paused), `zone`, `points`, `snap` boolean |
| `state` | Host | All outline fields plus `center` [latitude, longitude], `sideM` 1609.344, `hostReady` and `seekerReady` booleans |
| `reset` | Host | Full waiting Chase state with empty points for exactly the next round. Keep the pair connected. |
| `position` | Seeker | `valid: true` with `point`, `accuracyM`, `ageMs` and `source` (gps/manual), or `valid: false` with `reason` (noFix/stale/inaccurate/outside/background) |

- [x] Use finite [x, y] meters east and south from the shared center. Seeker and zone centers must lie within ±804.672 m per axis. GPS accuracy must be positive and at most 20 m, age 0–3000 ms. Manual samples use zero for both.
- [x] Preserve ordered vertices, including points outside the square. Accept empty points for fully clear Chase and 128, 129 or 161 vertices for the iOS shapes. Chase has a null zone. Endgame has a fixed zone with `center` and positive `radiusM`.
- [x] Allowlist fields at every level. Never forward the hider's GPS fix, moving trigger ring, route, seed or private settings.
- [x] Expect changed outlines up to four times per second. The host skips unchanged geometry. Quiet intervals are valid. Always forward full state on start, pause, resume, phase change and resync. Never queue a history of positions or outlines.

## 4. Recover and clean up

- [x] Use heartbeats to detect dead sockets. Support `ping` and `pong` with an echoed nonce. Heartbeats do not refresh GPS.
- [x] On disconnect send `peerStatus` and reserve both roles for 60 seconds from first loss. Accept `resume` with session ID and private token only for a vacant role. Return `resumed` with role, round, next sequence and peer availability.
- [x] When both peers connect or reconnect, send `syncRequired` to the host. Require fresh `state` or a next-round `reset` before incremental updates. Discard stale traffic.
- [x] On `leave` or timeout send `ended` and release sockets, tokens and timers. A server restart requires fresh pairing.

## 5. Verify locally

- [x] Test with real loopback sockets and deterministic timers. Cover approval, denial, expiry, simultaneous joins, two isolated pairs, malformed messages, private fields, stale sequences, reset, reconnect and cleanup.
- [x] Run `npm ci`, `npm run typecheck`, `npm run build` and `npm test`. Verify both health paths on the compiled server.
- [x] Provide a repeatable two-client smoke test. Run 60 seconds of changing outlines at 4 Hz and positions at 1 Hz. Then hold geometry steady with zero repeated outlines, continue positions and heartbeats, change the shape and reconnect. Report counts, bytes and latency.
- [x] Document local commands, message and error formats, and synthetic JSON fixtures the Swift client can reuse.

## Local verification

Node 25.9.0 passed clean installation, typecheck, build and 20 Vitest tests. The compiled loopback server passed both health checks and the JSON 404 check. See the [protocol and repeatable smoke command](RELAY.md) and [synthetic fixtures](fixtures/relay.json).

The smoke run took 65,000 ms before the final shape change and reconnect. Sent and received JSON byte counts matched in every row.

| Traffic | Count | Bytes each direction | Median ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Changing outlines | 240 | 374426 | 0.763 | 1.196 | 2.161 |
| Moving positions | 60 | 10791 | 0.669 | 0.925 | 2.020 |
| Quiet outlines | 0 | 0 | — | — | — |
| Quiet positions | 5 | 900 | 0.757 | 1.554 | 1.554 |
| Heartbeat round trips | 130 | 4420 | 0.340 | 0.983 | 1.248 |
| First changed outline after quiet | 1 | 1565 | 0.624 | 0.624 | 0.624 |
| Initial and recovery state | 2 | 1882 | 0.240 | 0.251 | 0.251 |
| Recovered position | 1 | 180 | 0.163 | 0.163 | 0.163 |

Seeker disconnect through reconnect, fresh state and fresh position took 4.75 ms. These results cover local relay behavior only. Deployment, cellular WSS, Swift rendering and field trials remain separate.
