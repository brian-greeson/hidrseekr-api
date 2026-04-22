# HidrSeekr API Spec

This document is the software engineer handoff for the HidrSeekr MVP API.

## Product Summary

HidrSeekr is a private multiplayer real-world hide and seek game for adult friend groups. Players join a host-created game, one player hides, and the rest become seekers. The hunt plays out on a live map with shared question cards, seeker-visible search regions, hider-earned curse cards, round-based scoring, and strict server-authoritative rules around timers, hidden information, and hider movement.

This document defines:
- HTTP resources and methods
- request and response schemas
- enum values
- validation and authorization rules
- caller-scoped visibility rules
- realtime websocket event payloads

It intentionally does not include infrastructure, storage, hosting, deployment, or internal implementation decisions.

## 1. General Conventions

- Base path: `/v1`
- Content type: `application/json`
- All timestamps are RFC 3339 UTC strings.
- All identifiers are UUID strings unless stated otherwise.
- All JSON property names use `snake_case`.
- All authenticated requests require `Authorization: Bearer <access_token>`.
- Numeric distances are meters.
- Durations use seconds unless stated otherwise.

## 2. Authorization Rules

- `POST /v1/auth/apple/exchange` does not require an access token.
- All other endpoints require an access token tied to a single player profile.
- A player may access game endpoints only for games they have joined.
- Host-only endpoints:
  - `PATCH /v1/games/{game_id}/rules`
  - `POST /v1/games/{game_id}/start`
  - `POST /v1/games/{game_id}/rounds/next`
- Seeker-only endpoints:
  - `POST /v1/rounds/{round_id}/questions/draw`
  - `POST /v1/questions/{question_run_id}/unlock-checkins`
  - `POST /v1/rounds/{round_id}/found-attempts`
- Hider-only endpoints:
  - `POST /v1/questions/{question_run_id}/answer`
  - `POST /v1/curse-instances/{curse_instance_id}/play`
  - `POST /v1/found-attempts/{found_attempt_id}/confirm`

## 3. Visibility Rules

- Seekers never receive the hider's exact location.
- Seekers never receive `zone_status`.
- The hider never receives seekers' exact locations.
- The hider receives their own `zone_status` and private curse inventory.
- The host has admin permissions for lobby/session control, but no additional secret round visibility unless the host is also the current hider.
- `players[].public_location` is caller-scoped:
  - seeker viewer: exact locations for seekers only
  - hider viewer: exact location for the hider only
  - lobby view: all locations omitted
  - round summary and completed game views: all locations omitted

## 4. Error Format

All non-2xx responses use this shape:

```json
{
  "error": {
    "code": "invalid_phase",
    "message": "Questions can only be drawn during hunt_active.",
    "details": {
      "phase": "seekers_returning"
    }
  }
}
```

### Common Error Codes

- `invalid_request`
- `unauthorized`
- `forbidden`
- `not_found`
- `invalid_phase`
- `invalid_invite`
- `rule_validation_failed`
- `already_joined`
- `not_joined`
- `game_not_joinable`
- `game_not_leaveable`
- `question_already_active`
- `question_locked`
- `question_not_active`
- `curse_not_available`
- `location_rejected`
- `find_not_allowed`
- `confirmation_not_allowed`

## 5. Shared Types

### Coordinate

```json
{
  "latitude": 39.7528,
  "longitude": -104.9992
}
```

### NotificationPreferences

```json
{
  "round_started": true,
  "question_answered": true,
  "curse_played": true,
  "found_requested": true,
  "game_completed": true
}
```

### PlayerProfile

```json
{
  "player_id": "uuid",
  "display_name": "Brian",
  "avatar_url": null,
  "notification_preferences": {
    "round_started": true,
    "question_answered": true,
    "curse_played": true,
    "found_requested": true,
    "game_completed": true
  },
  "created_at": "2026-03-28T14:00:00Z",
  "updated_at": "2026-03-28T14:00:00Z"
}
```

### TransportMode

Allowed values:

- `foot`
- `bike`
- `car`
- `transit`

### GameRulesWrite

Client-writable rule fields:

```json
{
  "game_duration_sec": 900,
  "hide_duration_sec": 120,
  "round_duration_sec": 1800,
  "max_hide_distance_from_start_m": 10000,
  "allowed_transport_modes": ["foot", "transit"],
  "hider_inventory_slots": 3
}
```

Validation:

- `game_duration_sec`: integer, `300` to `21600`
- `hide_duration_sec`: integer, `10` to `1800`
- `round_duration_sec`: integer, `60` to `7200`
- `max_hide_distance_from_start_m`: integer, `500` to `50000`
- `allowed_transport_modes`: non-empty array of unique `TransportMode`
- `hider_inventory_slots`: integer, `1` to `5`

### GameRules

Returned rule object:

```json
{
  "game_duration_sec": 900,
  "hide_duration_sec": 120,
  "round_duration_sec": 1800,
  "max_hide_distance_from_start_m": 10000,
  "allowed_transport_modes": ["foot", "transit"],
  "hider_inventory_slots": 3,
  "start_zone_radius_m": 100,
  "initial_hider_radius_m": 5000,
  "min_hider_radius_m": 3,
  "warning_countdown_sec": 10,
  "find_confirmation_radius_m": 25
}
```

### GameSummary

```json
{
  "game_id": "uuid",
  "title": "Friday Night Hunt",
  "invite_code": "HIDRSEEKR",
  "invite_link": "https://example.com/invite/opaque-token",
  "host_player_id": "uuid",
  "state": "lobby",
  "rules": {},
  "start_coordinate": {
    "latitude": 39.7528,
    "longitude": -104.9992
  },
  "created_at": "2026-03-28T14:00:00Z",
  "session_started_at": null,
  "session_ends_at": null,
  "rounds_completed": 0
}
```

`state` values:

- `lobby`
- `active`
- `complete`

### PlayerSummary

```json
{
  "player_id": "uuid",
  "display_name": "Maya",
  "palette": "sky",
  "is_host": false
}
```

`palette` values:

- `ember`
- `sky`
- `lime`
- `gold`

### PlayerStateView

```json
{
  "player": {
    "player_id": "uuid",
    "display_name": "Maya",
    "palette": "sky",
    "is_host": false
  },
  "round_role": "seeker",
  "score_total_hidden_sec": 312,
  "public_location": {
    "latitude": 39.7500,
    "longitude": -104.9800
  },
  "location_updated_at": "2026-03-28T14:22:00Z"
}
```

`round_role` values:

- `lobby`
- `hider`
- `seeker`

`public_location` is omitted or `null` when hidden from the caller.

### GeoJSONGeometry

`RegionSnapshot` uses standard GeoJSON geometry objects with:

- `type`: `Polygon` or `MultiPolygon`
- `coordinates`: GeoJSON WGS84 coordinate arrays in `[longitude, latitude]` order

### RegionSnapshot

```json
{
  "updated_at": "2026-03-28T14:24:00Z",
  "version": 3,
  "play_area": {
    "type": "Polygon",
    "coordinates": []
  },
  "excluded_regions": [
    {
      "type": "Polygon",
      "coordinates": []
    }
  ],
  "remaining_regions": [
    {
      "type": "Polygon",
      "coordinates": []
    }
  ]
}
```

### UnlockRequirement

```json
{
  "type": "dwell",
  "description": "Reach the museum marker and stay inside the circle for 20 seconds.",
  "target_coordinate": {
    "latitude": 39.7392,
    "longitude": -104.9903
  },
  "target_radius_m": 30,
  "required_dwell_sec": 20
}
```

`type` values:

- `none`
- `gps_arrival`
- `dwell`

### UnlockProgress

```json
{
  "status": "locked",
  "accumulated_dwell_sec": 8,
  "satisfied_at": null
}
```

`status` values:

- `not_required`
- `locked`
- `unlocked`

### QuestionCardDefinition

```json
{
  "question_card_id": "uuid",
  "title": "River Edge",
  "prompt": "Are you on the west side of the river corridor?",
  "subtitle": "This narrows the hunt to one half of the play area.",
  "unlock_requirement": {
    "type": "none",
    "description": "",
    "target_coordinate": null,
    "target_radius_m": null,
    "required_dwell_sec": null
  }
}
```

### QuestionRun

```json
{
  "question_run_id": "uuid",
  "card": {},
  "state": "active",
  "answer": null,
  "unlock_progress": {
    "status": "not_required",
    "accumulated_dwell_sec": null,
    "satisfied_at": null
  },
  "activated_at": "2026-03-28T14:25:00Z",
  "answered_at": null
}
```

`state` values:

- `active`
- `answered`

`answer` values:

- `yes`
- `no`
- `null`

### CurseCardDefinition

```json
{
  "curse_card_id": "uuid",
  "title": "Detour Dash",
  "effect_text": "Seekers must spend 20 seconds inside the marked detour circle.",
  "duration_hint": "20s"
}
```

### CurseInstance

```json
{
  "curse_instance_id": "uuid",
  "definition": {},
  "state": "available",
  "earned_at": "2026-03-28T14:28:00Z",
  "played_at": null
}
```

`state` values:

- `available`
- `played`

### CurseEffectState

```json
{
  "effect_id": "uuid",
  "curse_instance_id": "uuid",
  "title": "Detour Dash",
  "instruction_text": "Move into the detour circle and stay for 20 seconds before continuing.",
  "started_at": "2026-03-28T14:28:05Z",
  "ends_at": "2026-03-28T14:28:25Z",
  "status": "active"
}
```

`status` values:

- `active`
- `completed`
- `expired`

### BreachState

Allowed values:

- `clear`
- `warning`
- `countdown`
- `forfeited`

### LockedHidingCircle

```json
{
  "center": {
    "latitude": 39.7410,
    "longitude": -104.9810
  },
  "radius_m": 5000,
  "locked_at": "2026-03-28T14:10:00Z",
  "kind": "base"
}
```

`kind` values:

- `base`
- `shrink`

### ZoneStatus

```json
{
  "locked_circles": [
    {
      "center": {
        "latitude": 39.7410,
        "longitude": -104.9810
      },
      "radius_m": 5000,
      "locked_at": "2026-03-28T14:10:00Z",
      "kind": "base"
    },
    {
      "center": {
        "latitude": 39.7440,
        "longitude": -104.9780
      },
      "radius_m": 1260,
      "locked_at": "2026-03-28T14:18:00Z",
      "kind": "shrink"
    }
  ],
  "current_smallest_radius_m": 1260,
  "nearest_seeker_distance_m": 1840,
  "breach_state": "warning",
  "countdown_ends_at": null,
  "forfeit_at": null,
  "warning_threshold_distance_m": 5040
}
```

### FoundAttempt

```json
{
  "found_attempt_id": "uuid",
  "seeker_player_id": "uuid",
  "initiated_at": "2026-03-28T14:33:00Z"
}
```

### RoundSummary

```json
{
  "round_id": "uuid",
  "round_number": 2,
  "phase": "hunt_active",
  "hider_player_id": "uuid",
  "hiding_ends_at": "2026-03-28T14:10:00Z",
  "hunt_started_at": "2026-03-28T14:12:00Z",
  "round_ends_at": "2026-03-28T14:42:00Z",
  "completed_at": null,
  "active_question": null,
  "found_attempt": null,
  "outcome": null,
  "question_deck_remaining_count": 14
}
```

`phase` values:

- `lobby`
- `hiding`
- `seekers_returning`
- `hunt_active`
- `found_pending_confirmation`
- `round_complete`
- `game_complete`

`outcome` values:

- `found`
- `hider_forfeit`
- `round_expired`
- `session_expired`
- `null`

### ViewerPrivateState

```json
{
  "zone_status": null,
  "curse_inventory": [],
  "active_curse_effects": []
}
```

Notes:

- `zone_status` is present only for the current hider.
- `curse_inventory` is present only for the current hider.
- `active_curse_effects` contains only curse effects that apply to the current viewer.

### GameStateView

```json
{
  "server_time": "2026-03-28T14:25:00Z",
  "viewer_player_id": "uuid",
  "viewer_is_host": true,
  "viewer_round_role": "seeker",
  "game": {},
  "round": {},
  "players": [],
  "region_snapshot": {},
  "viewer_private": {}
}
```

## 6. Round Rule Semantics

These rules are API-visible and must be enforced consistently across REST and realtime behavior.

### Hider zone lifecycle

- When the hiding period ends, the API creates one base hiding circle centered on the hider's current accepted location.
- The base hiding circle uses `initial_hider_radius_m`.
- The base hiding circle never moves for the rest of the round.
- Let `d` be the nearest seeker distance in meters.
- Radius rule:
  - if `d >= 5000`, radius = `5000`
  - if `1000 <= d < 5000`, radius shrinks linearly from `5000` to `1000`
  - if `100 <= d < 1000`, radius shrinks linearly from `1000` to `3`
  - if `d < 100`, radius = `3`
- After hide-end, the legal hiding area is the intersection of all locked circles.
- The shrink curve uses the nearest seeker distance from the hider's current accepted location.
- On any hider heartbeat where the hider is inside the current legal area, the API computes the candidate allowed radius from the shrink curve.
- If the candidate radius is smaller than the current smallest locked radius, the API appends a new fixed shrink circle centered on that accepted hider location.
- If the candidate radius is equal to or greater than the current smallest locked radius, no new circle is created.
- If the hider is outside the legal area, no new circle is created and no existing circle moves.
- Locked circles never expand, move, or disappear during the round, even if seekers later move farther away.

### Hider breach behavior

- Let `warning_threshold_distance_m = current_smallest_radius_m * 4`.
- The hider is considered in-bounds only when their accepted location is inside every locked circle.
- If the hider is outside the legal area and nearest seeker distance is greater than `100`, `breach_state = warning`.
- If the hider is outside the legal area and nearest seeker distance is `<= 100`, `breach_state = countdown` and `countdown_ends_at = server_time + warning_countdown_sec`.
- If the hider re-enters the legal area before `countdown_ends_at`, breach clears immediately.
- If the hider is still outside the legal area at `countdown_ends_at`, the round ends with `outcome = hider_forfeit`.

### Scoring

- Hidden time accrues only during `hunt_active`.
- Hidden time does not accrue during `hiding`.
- For `found`, `hider_forfeit`, `round_expired`, and `session_expired`, the hider banks hidden time up to the round completion timestamp.

### Find confirmation

- A seeker may start a found attempt only if their accepted location is within `find_confirmation_radius_m` of the hider's accepted location.
- The round enters `found_pending_confirmation` after a valid found attempt.
- Only the current hider may confirm the found attempt.
- Hider confirmation ends the round with `outcome = found`.

## 7. REST Endpoints

### 7.1 `POST /v1/auth/apple/exchange`

Exchanges Apple sign-in credentials for an app access token.

Request:

```json
{
  "identity_token": "string",
  "authorization_code": "string",
  "display_name_hint": "Brian"
}
```

Response `200`:

```json
{
  "access_token": "string",
  "token_type": "Bearer",
  "expires_at": "2026-03-29T14:00:00Z",
  "profile": {}
}
```

Validation:

- `identity_token` required
- `authorization_code` required
- `display_name_hint` optional, max 32 chars

### 7.2 `GET /v1/me`

Returns the authenticated player profile.

Response `200`:

```json
{
  "profile": {}
}
```

### 7.3 `PATCH /v1/me`

Partially updates the authenticated player profile.

Request:

```json
{
  "display_name": "Brian",
  "avatar_url": null,
  "notification_preferences": {
    "round_started": true,
    "question_answered": true,
    "curse_played": true,
    "found_requested": true,
    "game_completed": true
  }
}
```

Response `200`:

```json
{
  "profile": {}
}
```

Validation:

- `display_name` optional, trimmed, `1` to `32` chars
- `avatar_url` optional, string URL or `null`
- `notification_preferences` optional, full object when present

### 7.4 `POST /v1/games`

Creates a private game and joins the creator as host.

Request:

```json
{
  "title": "Friday Night Hunt",
  "start_coordinate": {
    "latitude": 39.7528,
    "longitude": -104.9992
  },
  "rules": {}
}
```

Response `201`:

```json
{
  "state": {}
}
```

Validation:

- `title` required, `1` to `64` chars
- `start_coordinate` required
- `rules` required and must satisfy `GameRulesWrite`

### 7.5 `GET /v1/games/{game_id}`

Returns the current caller-scoped state for a joined game.

Response `200`:

```json
{
  "state": {}
}
```

Errors:

- `403 not_joined`
- `404 not_found`

### 7.6 `POST /v1/games/{game_id}/join`

Joins a private lobby by invite code or invite token.

Request:

```json
{
  "invite_code": "HIDRSEEKR",
  "invite_token": null
}
```

Exactly one of `invite_code` or `invite_token` is required.

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Joining is allowed only while `game.state = lobby`.
- If the caller is already joined, return `200` with the current `GameStateView`.

Errors:

- `403 invalid_invite`
- `409 game_not_joinable`

### 7.7 `POST /v1/games/{game_id}/leave`

Leaves a joined lobby.

Response `204`

Behavior:

- Leaving is allowed only while `game.state = lobby`.
- The host cannot leave the lobby while other members remain.

Errors:

- `403 not_joined`
- `409 game_not_leaveable`

### 7.8 `PATCH /v1/games/{game_id}/rules`

Updates host-editable rules in a lobby. Partial updates are allowed.

Request:

```json
{
  "game_duration_sec": 1200,
  "hide_duration_sec": 180,
  "round_duration_sec": 1500,
  "max_hide_distance_from_start_m": 12000,
  "allowed_transport_modes": ["foot", "bike"],
  "hider_inventory_slots": 4
}
```

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Only fields from `GameRulesWrite` may be patched.
- Unspecified fields remain unchanged.
- Immutable read-only rule fields cannot be patched.

Errors:

- `403 forbidden`
- `409 invalid_phase`
- `422 rule_validation_failed`

### 7.9 `POST /v1/games/{game_id}/start`

Starts the full game session.

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only when `game.state = lobby`
- Requires at least `2` joined players
- The first round is created immediately
- Hider rotation order is join order and repeats only after every joined player has hidden once

Errors:

- `403 forbidden`
- `409 invalid_phase`
- `422 invalid_request`

### 7.10 `POST /v1/games/{game_id}/rounds/next`

Starts the next round after a completed round.

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only when `game.state = active`
- Allowed only when `round.phase = round_complete`

Errors:

- `403 forbidden`
- `409 invalid_phase`

### 7.11 `GET /v1/games/{game_id}/bootstrap`

Returns the same caller-scoped snapshot as `GET /v1/games/{game_id}` and is intended for reconnect, relaunch, and deep-link resume flows.

Response `200`:

```json
{
  "state": {}
}
```

### 7.12 `POST /v1/rounds/{round_id}/locations`

Submits a location heartbeat for the authenticated player.

Request:

```json
{
  "coordinate": {
    "latitude": 39.7410,
    "longitude": -104.9810
  },
  "accuracy_m": 12.4,
  "recorded_at": "2026-03-28T14:20:00Z",
  "app_state": "foreground"
}
```

`app_state` values:

- `foreground`
- `background`

Response `200`:

```json
{
  "accepted": true,
  "server_time": "2026-03-28T14:20:01Z",
  "phase": "hunt_active",
  "zone_status": {
    "locked_circles": [
      {
        "center": {
          "latitude": 39.7410,
          "longitude": -104.9810
        },
        "radius_m": 5000,
        "locked_at": "2026-03-28T14:10:00Z",
        "kind": "base"
      },
      {
        "center": {
          "latitude": 39.7440,
          "longitude": -104.9780
        },
        "radius_m": 1260,
        "locked_at": "2026-03-28T14:18:00Z",
        "kind": "shrink"
      }
    ],
    "current_smallest_radius_m": 1260,
    "nearest_seeker_distance_m": 1840,
    "breach_state": "clear",
    "countdown_ends_at": null,
    "forfeit_at": null,
    "warning_threshold_distance_m": 5040
  }
}
```

Behavior:

- Heartbeats are accepted during `hiding`, `seekers_returning`, `hunt_active`, and `found_pending_confirmation`.
- `zone_status` is returned only when the caller is the current hider.
- During `hiding`, accepted hider heartbeats update the location that will be used when the hiding period ends.
- During `seekers_returning`, the API checks whether all seekers are inside the start zone.
- During all post-hide phases, the API applies stacked-circle hider-zone rules on every hider heartbeat.
- A legal hider heartbeat may append a new shrink circle if the shrink curve tightened below the current smallest locked radius.
- An illegal hider heartbeat never moves or replaces previously locked circles.

Validation:

- `accuracy_m` required, must be `>= 0`
- `recorded_at` required
- `coordinate` required

Errors:

- `403 not_joined`
- `409 invalid_phase`
- `422 location_rejected`

### 7.13 `POST /v1/rounds/{round_id}/questions/draw`

Activates the next shared question card.

Request:

```json
{}
```

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only during `hunt_active`
- Allowed only if there is no active unanswered question
- The next card comes from the curated round deck

Errors:

- `403 forbidden`
- `409 invalid_phase`
- `409 question_already_active`

### 7.14 `POST /v1/questions/{question_run_id}/unlock-checkins`

Submits seeker progress toward an action-based question unlock.

Request:

```json
{
  "coordinate": {
    "latitude": 39.7392,
    "longitude": -104.9903
  },
  "accuracy_m": 10,
  "recorded_at": "2026-03-28T14:26:30Z",
  "app_state": "foreground"
}
```

Response `200`:

```json
{
  "server_time": "2026-03-28T14:26:31Z",
  "question_run": {}
}
```

Behavior:

- Allowed only for a current active question
- Allowed only when `question_run.card.unlock_requirement.type != none`
- A successful unlock updates `question_run.unlock_progress.status` to `unlocked`

Errors:

- `403 forbidden`
- `409 question_not_active`
- `409 question_locked`

### 7.15 `POST /v1/questions/{question_run_id}/answer`

Records the hider's answer and applies the resulting map update.

Request:

```json
{
  "answer": "yes"
}
```

Allowed `answer` values:

- `yes`
- `no`

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only for the current hider
- Allowed only during `hunt_active`
- If the question had an unlock requirement, it must already be unlocked
- Answering a question grants exactly one curse card
- If the hider inventory is full, the newly earned curse is discarded and no extra inventory slot is created
- `region_snapshot` is updated in the returned state

Errors:

- `403 forbidden`
- `409 question_not_active`
- `409 question_locked`

### 7.16 `POST /v1/curse-instances/{curse_instance_id}/play`

Plays one earned curse card.

Request:

```json
{}
```

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only for the current hider
- Allowed only for `CurseInstance.state = available`
- Playing a curse changes the curse instance state to `played`
- Any active seeker-facing instructions appear in `viewer_private.active_curse_effects`

Errors:

- `403 forbidden`
- `409 curse_not_available`

### 7.17 `POST /v1/rounds/{round_id}/found-attempts`

Starts a found attempt when a seeker reaches the hider.

Request:

```json
{}
```

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only during `hunt_active`
- Allowed only for seekers
- The caller's latest accepted location must be within `find_confirmation_radius_m` of the hider's latest accepted location
- A valid request transitions the round to `found_pending_confirmation`

Errors:

- `403 forbidden`
- `409 invalid_phase`
- `422 find_not_allowed`

### 7.18 `POST /v1/found-attempts/{found_attempt_id}/confirm`

Confirms a pending found attempt and ends the round.

Request:

```json
{}
```

Response `200`:

```json
{
  "state": {}
}
```

Behavior:

- Allowed only for the current hider
- Allowed only while `round.phase = found_pending_confirmation`
- Confirmation ends the round with `outcome = found`

Errors:

- `403 forbidden`
- `409 confirmation_not_allowed`

## 8. Realtime WebSocket

### 8.1 Connection

Path:

- `WSS /v1/realtime?game_id={game_id}`

Authorization:

- same bearer token as REST

### 8.2 Event Envelope

Every websocket message uses this envelope:

```json
{
  "event_id": "uuid",
  "sequence": 184,
  "type": "round.phase_changed",
  "game_id": "uuid",
  "round_id": "uuid",
  "occurred_at": "2026-03-28T14:25:02Z",
  "payload": {}
}
```

Rules:

- `sequence` is monotonically increasing per game
- clients must apply events in ascending `sequence` order
- if the client detects a gap, it should fetch `GET /v1/games/{game_id}/bootstrap`

### 8.3 Event Types

#### `player.joined`

```json
{
  "player": {}
}
```

#### `player.left`

```json
{
  "player_id": "uuid"
}
```

#### `round.phase_changed`

```json
{
  "phase": "hunt_active",
  "round": {}
}
```

#### `player.location_public_updated`

Visibility:

- seekers receive seeker locations only
- hider receives their own location only

Payload:

```json
{
  "player_id": "uuid",
  "round_role": "seeker",
  "public_location": {
    "latitude": 39.7500,
    "longitude": -104.9800
  },
  "location_updated_at": "2026-03-28T14:25:05Z"
}
```

#### `question.activated`

```json
{
  "question_run": {}
}
```

#### `question.unlocked`

```json
{
  "question_run": {}
}
```

#### `question.answered`

```json
{
  "question_run": {},
  "region_snapshot": {}
}
```

#### `map.regions.updated`

```json
{
  "region_snapshot": {}
}
```

#### `hider.zone.updated`

Visibility:

- current hider only

```json
{
  "zone_status": {}
}
```

#### `hider.breach.warning`

Visibility:

- current hider only

```json
{
  "zone_status": {}
}
```

#### `hider.breach.countdown_started`

Visibility:

- current hider only

```json
{
  "zone_status": {}
}
```

#### `hider.breach.cleared`

Visibility:

- current hider only

```json
{
  "zone_status": {}
}
```

#### `curse.earned`

Visibility:

- current hider only

```json
{
  "curse_instance": {}
}
```

#### `curse.played`

```json
{
  "curse_instance": {},
  "effect": {}
}
```

#### `found.requested`

```json
{
  "found_attempt": {}
}
```

#### `found.confirmed`

```json
{
  "found_attempt": {},
  "round": {}
}
```

#### `round.forfeited`

```json
{
  "round": {}
}
```

#### `round.completed`

```json
{
  "round": {},
  "players": []
}
```

#### `game.completed`

```json
{
  "game": {},
  "players": []
}
```

## 9. Response Summary By Endpoint

### Returns `GameStateView`

- `POST /v1/games`
- `GET /v1/games/{game_id}`
- `POST /v1/games/{game_id}/join`
- `PATCH /v1/games/{game_id}/rules`
- `POST /v1/games/{game_id}/start`
- `POST /v1/games/{game_id}/rounds/next`
- `GET /v1/games/{game_id}/bootstrap`
- `POST /v1/rounds/{round_id}/questions/draw`
- `POST /v1/questions/{question_run_id}/answer`
- `POST /v1/curse-instances/{curse_instance_id}/play`
- `POST /v1/rounds/{round_id}/found-attempts`
- `POST /v1/found-attempts/{found_attempt_id}/confirm`

### Returns endpoint-specific payloads

- `POST /v1/auth/apple/exchange`
- `GET /v1/me`
- `PATCH /v1/me`
- `POST /v1/games/{game_id}/leave`
- `POST /v1/rounds/{round_id}/locations`
- `POST /v1/questions/{question_run_id}/unlock-checkins`
