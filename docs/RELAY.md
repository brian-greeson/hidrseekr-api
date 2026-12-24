# Two-phone game protocol

Run a single Node process. Health is `GET /up`. Use `wss://<host>/relay` or simulator loopback `ws://127.0.0.1:3000/relay`. The endpoint path stays unchanged. Include numeric `protocolVersion: 3` on every `create`, `join` and `resume`. Missing or unsupported versions receive `updateRequired` before an invite is allocated or consumed or a session is resumed. Both phones must update. Send one UTF-8 JSON object per text message with a string `type`. Do not put credentials in URLs. [Synthetic examples](fixtures/relay.json) are decoded by the Swift tests.

## Pairing and continuity

Both `create` and `join` require `consent: true` after the player accepts sharing for this game. Links prefill Join. The initial lobby omits center, own, seeker and waitingCircle. Do not collect, queue or send positions until the relay reports `sharing: true`. Only the first host `start` enables this. While `preparing` is true the relay waits for both phones and valid spacing, then starts the clock automatically. Sharing continues through results, role swaps and reconnects until game closure. Use the ordinary Start Round action on later rounds.

`paired` also supplies a separate `leaveToken` for cancellation only. On Leave stop GPS and discard all tracks and resume data immediately. To retry a failed leave, send `cancelGame` with sessionId and the leave-only credential in `token` on a fresh connection. It returns an idempotent `ended` acknowledgement. Never resume to deliver a cancellation.

- Host sends `create`. Save the `created` response's sessionId, private token and six-character code (including leading zeros). Codes expire after 10 minutes.
- Seeker sends `join` with the code from a link or manual entry. The first valid join immediately consumes the code. Each phone receives `paired` with role (host or seeker), sessionId, roundId, nextSeq and a full `state`. Only the seeker receives a new token. Each phone saves its own credential in Keychain.
- Either phone may send `ping` with a nonce of up to 64 characters. Only the sender gets `pong`. Protocol pings check connection health and estimate transit. Neither heartbeat refreshes location.
- Loss sends `peerStatus` with connected false. Active play continues during reconnects. After more than four continuous hours with both phones absent, end the session. Either authenticated return clears the deadline. Reopen automatically and send `resume` with sessionId and token. Read roundId, nextSeq and peerConnected from `resumed`. Once both are connected the peer receives connected true and both receive full state. Supply fresh GPS or reaffirm a test source. Stale commands are discarded. A pending offline host reset is valid only against its original round.
- Either player may send `leave`. Clear credentials and local tracks on explicit leave, `ended` or `invalidResume`. Only resume a game that has not been left. Errors contain only type and code. A roleOccupied response permits a retry after the old connection closes.

### Offline movement and restart recovery

The relay sends `recovering` to a returning GPS phone with its last accepted `capturedMs` when known. Upload only newer samples. Each `track` input carries up to 96 time-ordered samples with coordinate, accuracy, captured epoch milliseconds and moving milliseconds. Include `sentMs`, batch `movingMs`, reported `shrinkMs` and `final`. The relay uses individual intervals, the saved balance and exemptions to calculate costs. A historical fix never triggers a swept crossing. Use a fresh endpoint for the return decision.

With `durable` enabled retain local fixes until `saved` for this session confirms `capturedMs`. A socket acknowledgement can precede the Valkey save. Retain the last server overlay offline and move only the local GPS marker. Only the hider receives precise `moveMs`. Stop the local countdown while still or moving for free. Apply accumulated shrink only on the API.

After shrink the nearest permitted point determines `returnMs` at 5 mph. Movement is free until re-entry or the deadline. A repeat outage retains the original deadline. Replay timestamped fixes for earlier re-entry. Offline crossings incur no retroactive penalty.

## Shrinking area

Omit `islands` for the standard inward edge overlay. For Islands add `"islands": {"perMinute":4,"variation":10,"protectionFt":250}` alongside `hide` in the creation message below. The selection survives area changes, resets and role swaps.

The first shrink starts four islands on clear ground, preferably one per quadrant. They share the same area budget. Use whole numbers for additional islands per active minute (1–12), relative speed variation in percent (0–90) and the protected radius in feet for the one-mile square (10–1000). Only movement with no remaining Move Time outside an open question advances island timing. A miss applies its area penalty immediately without advancing the timed schedule. Islands can start only on clear ground outside the protected circle. When no center is available, skip the start. Existing fronts grow around the circle. Previously protected space can fill gradually when shrinkage resumes. Protection takes precedence if the remaining clear area cannot fit the requested shrinkage.

Both phones receive `islandMask` in map snapshots. Base64-decode and inflate raw DEFLATE to exactly 18,432 bytes. The 384 × 384 grid starts at the northwest corner, ordered left to right then top to bottom, low bit first. A set bit excludes that cell. A missing field retains the previous mask. An empty string clears it. Apply it immediately as an additional exclusion alongside answer limits and the normal Endgame geometry. With Islands, `points` is empty before Endgame. No player needs the island seeds or protected center to render the map.

## Game settings

Every creation requires the full `hide` settings object. Both roles receive it in `state.payload.hide`, including on reconnect and after role changes. The relay rejects `phase` and `tune` commands. The two phases are `chase` and `endgame`.

```json
{
  "type": "create",
  "protocolVersion": 3,
  "consent": true,
  "hide": {
    "share": false,
    "initial": 100,
    "final": 15,
    "minutes": {
      "short": 5, "long": 5, "direction": 5, "street": 5,
      "business": 5, "feet": 5, "selfie": 5, "random": 5
    }
  }
}
```

Each speed is 2–200 ft/s. Each duration is 1–1,440 whole minutes. Keep the existing `chase` wire phase between release and Endgame. The hider receives `moveClock` with rounded-up `seconds` and a `moving` flag indicating movement that spends time or shrinks the area. The seeker receives only `seconds` when sharing is enabled and no clock otherwise. The clock starts empty, has no cap and disappears at Endgame.

From receipt until resolution or expiry, freeze movement costs. Award unused active milliseconds at successful submission. A skip and a success both clear consecutive misses. Expiry returns the card immediately. The first three consecutive expiries multiply the current radius by 0.9487, 0.8944 and 0.5 respectively, clamped to the trigger. The fourth starts Endgame. Retain all previous exclusions. The latest `hideResult` contains question `id`, `kind` (answered, skipped or expired) and `misses`. Only the hider may receive `awardMs`. Deduplicate by question ID on reconnect. During Endgame the five-minute deadline leaves the question open and forces closing until resolution.

## Player input

After synchronization send exactly type `input`, sessionId, roundId, seq and payload. Use one increasing positive safe integer sequence per sender across rounds and reconnects. Gaps are allowed. Only accepted commands consume a sequence. Every payload has an action and only its listed fields. The socket determines the role.

| Action | Fields | Who |
| --- | --- | --- |
| gps | coordinate [latitude, longitude] in degrees, capturedMs (phone epoch milliseconds), ageMs at send, accuracyM, optional nonnegative speedMps | Both |
| invalid | reason (noFix, inaccurate, stale, outside, background) | Both |
| source | source (GPS, Manual or host-only Auto) | Both |
| manual | point [east, south] in meters, ended boolean | Own manual dot |
| speed | speed in mph from 0 through 10 | Host |
| area | center [latitude, longitude] for a new round while waiting | Host |
| headStart | minutes (nonnegative whole minutes, safe as integer milliseconds) | Original creator before first start |
| track | samples, sentMs, movingMs, shrinkMs, final | Reconnecting GPS phone |
| receipt | questionId, delayMs since first receipt | Hider |
| start, reset | No extra fields | Host |

Send each new foreground fix once, usually about once a second. Use only valid accuracy through 20 m. Age must be nonnegative and remain within three seconds including transit. Capture order is measured per phone. The server uses elapsed receipt time for expiry. The shared square extends 804.672 m in each direction. Initial GPS centering rounds the host fix to a 0.01° grid. Manually moving the square takes precedence.

Only the server chooses readiness, phase, locked zone, movement credit and clear geometry. After three seconds without a fresh GPS fix, hold movement. After 15 seconds mark the position outdated during play or invalidate readiness while waiting. The game clock continues. After recovery, the server checks current distance without sweeping a path across the gap. Reset retains area, sources, pair and game settings and advances roundId once.

## Head start

Both roles receive headStartMinutes (default 5), canEditDuration, tooFar and, while preparing a timed start with a valid seeker position, waitingCircle with the seeker’s current center and radiusM. Start requires separation at most 15 m. Zero instead requires separation strictly greater than the trigger radius. The duration locks on first start and survives resets and role swaps.

During play, optional headStart carries the fixed starting center in local meters, radiusM, seconds rounded up and violation. Its presence takes precedence over the underlying chase phase. Keep the map clear. Fix the waiting circle’s center at the seeker’s accepted starting position. Neither circle includes a hider fix. After five continuous active seconds beyond 15 m, violation freezes only the countdown. Scoring continues. Reentry clears the grace period and hold. Expiry wins a tie. Connection loss does not pause either clock. Reconnect with the current snapshot.

On removal of headStart during live play, release once, then use phase and zone as usual. Check proximity at release. Reject phase overrides, questions and Found during the wait. Found still requires Endgame.

## State and privacy

The server sends `state` with sessionId, roundId, shared increasing seq and a role-specific payload. Fields depend on sharing and role. Before first Start omit location geometry as described in [pairing](#pairing-and-continuity). During play the payload includes accepted (last accepted input sequence for this role), status, phase, readiness, location issue, center, sideM, zone, snap, own dot, source and own issue. Only the host gets seeker, speed and tooClose. No phone supplies an outline. No seeker message includes a private hider fix, trail, seed or moving trigger ring.

Draw points as ordered local meter pairs. An empty array clears the square. An absent points field retains the previous outline during marker changes. Before Endgame, edge points form a fixed convex polygon with a variable vertex count. Apply these updates immediately. In Endgame, intersect the current points with `fixedOutline` from the last transition or resync. An empty fixed outline removes this limit. Both phones receive `permanentQuestions` and intersect the result with every calculated answer marked `permanent`, regardless of clue visibility. Only the host receives `blocked` when movement is refused. Other standard shapes have 128 vertices. Exterior Endgame shapes have 129 or 161. Changes coalesce to at most 4 Hz outside transitions. Snap on a full transition or count change, otherwise interpolate for 250 ms. The fixed zone has center and radiusM. It discloses the point of contact, and the late outline itself can narrow the location to a few feet.

Use at most 32 KiB per message and 24 incoming frames per second per socket including control traffic. A slow receiver exceeding 64 KiB queued output is disconnected. The process accepts 128 sockets and 128 sessions. Joining is limited to 10 attempts per minute per source address.

## Verification

Run `npm run typecheck`, `npm run build`, `npm test`, `npm run test:history` and `npm run smoke`. The smoke test compares both map streams through movement, reconnect and GPS contact. Run `node scripts/bench.mjs` after building for synthetic movement timing and heap use.

Keep `docs/fixtures/engine.json` as a fixed reference from the retired Swift playground. Add new gameplay regressions directly to the API tests. Run `node scripts/fixtures.mjs` after building to refresh the wire and projection samples. Copy relay.json and projection.json from docs/fixtures to the sibling HidrSeekrTests directory and run the [paired tests](https://github.com/brian-greeson/hidrseekr-ios/blob/main/docs/TWO_PHONE_TEST_PLAN.md).

## Questions and photos

While playing, the seeker sends `ask` with the current lowercase `phase` and `card`. Card IDs are `short`, `long`, `direction`, `street`, `business`, `feet`, `selfie` and `random`. Only direction takes an `axis` of North or East. The host sends `submit` for a calculated answer or `cantAnswer` for any open question, each with `questionId`. Photo submission uses HTTP instead. The server fixes the seeker’s position at ask time, then uses the hider’s position at submission for distance and direction answers.

The submitting phone must be online for questions, answers and Found. The peer may be offline. An undelivered question occupies the slot with `questions.pending` true. On first phone receipt, save the time and send `receipt`. Retry lost acknowledgements with the original elapsed delay. Repeated delivery never restarts the timer. A simulated hider must also send the receipt before submitting, including after a role swap. Once received the timer continues through any later disconnect. No offline submissions are queued.

State includes `questions` with optional open prompt, used IDs, cooldown seconds by card and remaining answer seconds. After Can’t answer, the optional `declined` prompt explains why the card returned until the next ask or phase change. It never enters clue history. Only the host receives the optional boolean `preview`. If the answer changes between map frames, the host receives a state update without outline points. The next scheduled map update still goes out on time. In Endgame an overdue prompt forces shrinking until closure. Timers advance only during play. Phase changes cancel the open prompt and refresh the deck. Accepted answers arrive as `answers` messages with sessionId, roundId, zero-based index and an answers array. Replace history starting at index, replaying from zero on resync. Each answer contains the prompt, id, at (epoch milliseconds) and, for calculations, yes and the seeker center in local meters. Distance prompts include radiusM. Reset clears history.

Send a JPEG body up to 1,000,000 bytes and 2048 pixels on its longest edge via PUT /photos/{sessionId}/{roundId}/{questionId} with Content-Type image/jpeg. GET on that path retrieves the submitted JPEG. Use HTTPS on the relay host (HTTP for simulator loopback only) with Authorization Bearer followed by the existing role token. A successful PUT returns 201 and publishes the answer. Never send photo bytes, storage keys or bearer tokens in the question stream.

## Invites, finds and role changes

Sharing uses the configured app association on the hosted relay at `/join/{six digits}`. The web preview does not join a session. Opening the invite in iOS fills the code. Agree & Join sends the same consent-bearing request as manual entry. Backing out leaves the code available. The fallback page opens `hidrseekr://join/{six digits}`. The URL contains no session token.

During active Endgame the seeker can PUT a JPEG to `/photos/{sessionId}/{roundId}/find` under the same limits as question photos. Each accepted upload gets a unique ID. Both players receive `find` with `id` and `status` in the map payload. Only one find can be pending. Read the photo with the existing authenticated GET using that ID. A pending find survives reconnects.

Only the hider can send `confirmFind` or `rejectFind` with the pending `findId`. Either decision revokes the photo and initiates deletion. Rejection keeps the current round, question and clock. Confirmation sets the game status to `complete` and stops play. Either player can then send `nextRound` with no other fields. The first accepted input advances the round, clears photos and questions, keeps the square and game settings, and swaps roles. Concurrent old-round inputs are ignored. The test-only reset preserves roles.

Each state envelope includes the recipient’s current `role`. Adopt a changed role on the full map for the new round. Input sequences, credentials and GPS or Manual source stay with the phone. Auto becomes Manual for a new seeker. The new hider starts the next round with the locked duration after both phones pass readiness.

## Scoring

Send an optional `name` with `create` or `join` (up to 128 UTF-16 code units). Blank or missing names become Player-1 and Player-2. Player 1 created the game and keeps End Game permission even while seeking.

Each map payload includes `score` with `me`, `hider`, `round`, and `players`. Each player has a stable numeric `id`, a display `name`, and cumulative `seconds`. Names need not be unique. Sort by descending whole seconds and share ranks on equal totals. Scores update once per second during play even when the map is stationary. The scoring round advances only on Next Round. Area changes and test resets discard the unfinished attempt without advancing the scoring round.

Count active time from round start, including any head start. The server freezes the displayed score when it receives the authenticated Found request. Processing and confirmation time do not count on acceptance. Failed uploads and rejected photos restore uninterrupted active time. Keep fractions across rounds before displaying whole seconds.

Either player may request the next round. Between rounds only player 1 can send the input action `endGame` with no extra fields. Both receive `ended` with reason `finished` and their own final `score`. All players at the highest whole-second total win. Leave and timeout close the session without declaring winners.

When PostgreSQL is configured, the server saves each player's cumulative hiding time and message count by player number. Player numbers stay with the same person across role changes. Each started round records the hider, timing, outcome and credited milliseconds. History displays the current profile name for linked players and `Player-1`, `Player-2`, etc. for guests.
