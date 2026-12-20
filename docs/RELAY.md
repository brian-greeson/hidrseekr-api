# Phase 1 relay for iOS

Use Node 25.9.0. Run `npm ci`, `npm run typecheck`, `npm run build` and `npm test`. Run `npm start` for port 3000 or set PORT. For local simulators use `ws://127.0.0.1:3000/v1/relay`. For physical phones use `wss://<host>/v1/relay` behind TLS on one service instance running one process. Check HTTPS /up and /v1/up and test WSS over cellular before field use. Restarting loses all sessions.

Use URLSessionWebSocketTask string messages. Each is one UTF-8 JSON object up to 32 KiB. Include integer `v` equal to 1 and string `type` on every message. Only the fields listed below are allowed. No credentials in URLs, analytics or logs. Keep each token private to its phone.

[relay.json](fixtures/relay.json) is a dictionary of synthetic wire objects. Decode individual values by their type. The keys host and seeker distinguish the two paired replies. Replace placeholder credentials and IDs during live use. Tests send the game fixtures through real sockets.

## Pairing

1. Host sends `create` with no extra fields. Save `sessionId` and `token` from `created`. Display `code` as a six-digit string, including leading zeros. It lasts 120 seconds.
2. Seeker sends `join` with `code`. Seeker receives `pending` and host receives `joinRequested` with the same `requestId`. One slot lasts 30 seconds or until code expiry, whichever comes first.
3. Host sends `decide` with `requestId` and boolean `approve`. Pending seeker may send `withdraw` with no extra fields. Denial, withdrawal or request timeout sends both connected phones `joinClosed` with `requestId` and `reason` of denied, withdrawn or expired. The unexpired code works again.
4. Approval consumes the code. Both receive `paired` with role (host or seeker), sessionId, roundId 1 and nextSeq 1. Only the seeker reply contains a new token. The host retains its original token. Wait for synchronization as below.

## Game traffic

Send exactly v, type, sessionId, roundId, seq and payload. Each sender has one increasing integer sequence across all game types, rounds and reconnects. Gaps are OK. Maximum seq is 9007199254740990. Validation failures consume no sequence. Accepted messages go only to the other socket. No acknowledgments or replay. The admin view holds only the latest map and seeker sample in memory, with no coordinate history.

| Type | Required payload |
| --- | --- |
| Host outline | phase (chase or endgame), status (waiting, playing or paused), zone, points and boolean snap |
| Host state | All outline fields plus center [latitude, longitude] in degrees, sideM 1609.344 and booleans hostReady and seekerReady |
| Host reset | Full state for roundId exactly one higher, chase, waiting, zone null and points [] |
| Seeker position | valid true, point, accuracyM, ageMs and source (gps or manual). Alternatively only valid false and reason (noFix, stale, inaccurate, outside or background) |

Vectors are finite [east, south] meters from the shared origin. Seeker point and zone center are inside ±804.672 on each axis, inclusive. GPS accuracy is greater than 0 through 20 m and age is 0 through 3000 ms. Manual uses zero for both. Send fresh positions around 1 Hz and signal invalidity explicitly.

Chase requires explicit null for zone (use encodeNil in Swift). Endgame requires a fixed zone object containing only center and positive radiusM. Send 128, 129 or 161 ordered points, including vertices outside the square. Empty points mean fully clear Chase only. Build a public DTO on the host. Never include the hider fix, moving ring, route, seed or tuning. The shape itself can narrow down the hider's location.

The host owns all rules and transitions. Compare geometry before encoding, coalesce to about 4 Hz and send the final change. The seeker retains the last shape through silence. Always send full state on start, pause, resume and phase changes even for identical shapes. The relay forwards all valid snapshots without comparing them.

## Recovery

- After pairing or reconnection with both phones present, host receives `syncRequired` with sessionId, roundId and nextSeq. Send a fresh state or next-round reset first. The seeker waits for it before sending fresh positions. Discard buffered updates and snap to recovered geometry.
- On loss the remaining phone receives `peerStatus` with connected false. Freeze play. The first loss starts a shared 60-second deadline. Both roles remain reserved. Open a fresh socket and send `resume` with sessionId and token. A vacant role gets `resumed` with sessionId, role, roundId, nextSeq and peerConnected. The existing peer gets peerStatus with connected true. Only restoring both cancels the deadline. If reset was requested offline, send it at sync.
- Server sends WebSocket control pings every 15 seconds and drops a socket missing the next deadline. Either phone may also send JSON `ping` with a string nonce (up to 64 UTF-16 units). Only that phone receives `pong` with the nonce. Dispatch replies by type since they can interleave with game data. Heartbeats never extend GPS freshness. Use sample age, transit estimate and local receipt time.
- Either paired phone or the waiting host may send `leave`. Connected participants receive `ended` with reason left, timeout or codeExpired before normal close. Delete credentials and pair again. Before approval a host disconnect ends pairing and a seeker disconnect withdraws.

## Errors and limits

Errors go to the sender as `{"v":1,"type":"error","code":"invalidPayload"}` with no echoed input.

| Codes | Action |
| --- | --- |
| invalidJson, binary, unsupportedVersion, unknownType, invalidMessage, invalidPayload | Correct encoding, version or fields. |
| unauthorized, busy, invalidRequest, invalidCode | Check role, pending request and code. |
| wrongSession, wrongRound, invalidSequence | Discard stale traffic and check current counters. |
| peerOffline, syncRequired | Wait for both phones and the fresh snapshot. |
| roleOccupied, invalidResume | Wait for the previous socket to disconnect, or pair anew for an invalid credential or lost session. |
| capacity, rateLimited | Back off. Join limit is 10 attempts per rolling minute per TCP source address. Phones behind one proxy may share it. |

At most 128 sockets (HTTP 503 at capacity), 128 sessions and 1024 active join-limit addresses. Upgrade path must match exactly. More than 24 incoming messages including control pings and pongs per one-second window closes with 1008. Oversize closes with 1009. A send that would exceed 64 KiB buffered output drops the connection. Resume after transport loss.

## Local smoke test

Run `npm run smoke`. It builds and starts an ephemeral compiled loopback server, checks HTTP, pairs two clients and compares every measured reply with the expected object. It runs 60 seconds at 4 Hz with 1 Hz positions, then five seconds of positions and heartbeats without outlines. A changed outline follows, then seeker reconnect, resync, fresh position and leave. Unexpected or repeated messages fail the ordered checks.

Columns are count, sent and received JSON bytes, then median, p95 and maximum milliseconds from before encoding through receipt and parsing. Heartbeats measure round trips. Counts exclude control frames and pairing traffic. Local measurements do not include cellular transit, GPS or rendering.
