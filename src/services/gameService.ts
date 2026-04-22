import { and, eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "../db/client.js";
import { gameMembers, games, realtimeEvents } from "../db/schema.js";
import { config } from "../config.js";
import { palettes } from "../domain/defaults.js";
import {
  ApiError,
  forbidden,
  invalidRequest,
  notFound,
} from "../domain/errors.js";
import {
  applyAnswerRegion,
  circleGeometry,
  coordinateInAllCircles,
  coordinateInCircle,
  distanceMeters,
  emptyRegionSnapshot,
  shrinkRadiusFromNearestDistance,
} from "../domain/geo.js";
import { addSeconds, diffSeconds, isAtOrPast, nowIso } from "../domain/time.js";
import type {
  AppState,
  Coordinate,
  CurseEffectState,
  CurseInstance,
  FoundAttempt,
  GameAggregate,
  GameMember,
  GameRules,
  GameStateView,
  InternalQuestionRun,
  LocationRecord,
  LockedHidingCircle,
  PlayerProfile,
  PlayerStateView,
  QuestionAnswer,
  QuestionRun,
  RealtimeEventEnvelope,
  RealtimeEventType,
  RegionSnapshot,
  RoundAggregate,
  RoundPhase,
  RoundRole,
  RoundSummary,
  ZoneStatus,
} from "../domain/types.js";
import { buildCurseDeck, buildQuestionDeck } from "../domain/cards.js";
import { completeRules } from "../domain/validation.js";

type GameRow = typeof games.$inferSelect;
type PendingEvent = {
  type: RealtimeEventType;
  round_id: string | null;
  payload: unknown;
};

type RealtimeListener = (event: RealtimeEventEnvelope, aggregate: GameAggregate) => void;
const realtimeListeners = new Set<RealtimeListener>();

export function onRealtimeEvent(listener: RealtimeListener): () => void {
  realtimeListeners.add(listener);
  return () => realtimeListeners.delete(listener);
}

export async function createGame(
  player: PlayerProfile,
  input: {
    title: string;
    start_coordinate: Coordinate;
    rules: Parameters<typeof completeRules>[0];
  },
): Promise<GameStateView> {
  const now = nowIso();
  const rules = completeRules(input.rules);
  const gameId = randomUUID();
  const inviteCode = await uniqueInviteCode();
  const inviteToken = randomBytes(24).toString("base64url");
  const host = toMember(player, true, 0, now);
  const aggregate: GameAggregate = {
    game: {
      game_id: gameId,
      title: input.title,
      invite_code: inviteCode,
      invite_link: inviteLink(inviteToken),
      host_player_id: player.player_id,
      state: "lobby",
      rules,
      start_coordinate: input.start_coordinate,
      created_at: now,
      session_started_at: null,
      session_ends_at: null,
      rounds_completed: 0,
    },
    members: [host],
    current_round_id: null,
    rounds: [],
  };

  await db.transaction(async (tx) => {
    await tx.insert(games).values({
      gameId,
      inviteCode,
      inviteToken,
      hostPlayerId: player.player_id,
      state: aggregate.game.state,
      aggregate,
    });
    await tx.insert(gameMembers).values({
      gameId,
      playerId: player.player_id,
    });
  });

  return serializeGameState(aggregate, player.player_id, now);
}

export async function getGameState(gameId: string, playerId: string): Promise<GameStateView> {
  const row = await loadGame(gameId);
  const { aggregate, events } = advanceClock(row.aggregate, nowIso());
  ensureJoined(aggregate, playerId);
  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, nowIso());
}

export async function joinGame(
  gameId: string,
  player: PlayerProfile,
  invite: { invite_code?: string | null | undefined; invite_token?: string | null | undefined },
): Promise<GameStateView> {
  const row = await loadGame(gameId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);

  const existing = aggregate.members.find((member) => member.player_id === player.player_id);
  if (existing) {
    await saveAndEmit(row.gameId, aggregate, events);
    return serializeGameState(aggregate, player.player_id, now);
  }

  if (aggregate.game.state !== "lobby") {
    throw new ApiError(409, "game_not_joinable", "Joining is allowed only while the game is in lobby.");
  }
  const inviteMatches = invite.invite_code
    ? invite.invite_code.toUpperCase() === row.inviteCode
    : invite.invite_token === row.inviteToken;
  if (!inviteMatches) {
    throw new ApiError(403, "invalid_invite", "Invite code or token is invalid.");
  }

  const member = toMember(player, false, aggregate.members.length, now);
  aggregate.members.push(member);
  events.push({ type: "player.joined", round_id: aggregate.current_round_id, payload: { player: publicPlayer(member) } });

  await db.transaction(async (tx) => {
    await tx.insert(gameMembers).values({ gameId, playerId: player.player_id });
    await tx
      .update(games)
      .set({ aggregate, state: aggregate.game.state, updatedAt: new Date() })
      .where(eq(games.gameId, gameId));
  });
  await emitEvents(gameId, aggregate, events);

  return serializeGameState(aggregate, player.player_id, now);
}

export async function leaveGame(gameId: string, playerId: string): Promise<void> {
  const row = await loadGame(gameId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const member = ensureJoined(aggregate, playerId);
  if (aggregate.game.state !== "lobby") {
    throw new ApiError(409, "game_not_leaveable", "Leaving is allowed only while the game is in lobby.");
  }
  if (member.is_host && aggregate.members.length > 1) {
    throw new ApiError(409, "game_not_leaveable", "The host cannot leave while other members remain.");
  }

  aggregate.members = aggregate.members.filter((candidate) => candidate.player_id !== playerId);
  events.push({ type: "player.left", round_id: aggregate.current_round_id, payload: { player_id: playerId } });

  await db.transaction(async (tx) => {
    await tx
      .delete(gameMembers)
      .where(and(eq(gameMembers.gameId, gameId), eq(gameMembers.playerId, playerId)));
    await tx
      .update(games)
      .set({ aggregate, state: aggregate.game.state, updatedAt: new Date() })
      .where(eq(games.gameId, gameId));
  });
  await emitEvents(gameId, aggregate, events);
}

export async function patchRules(
  gameId: string,
  playerId: string,
  patch: Partial<{ [K in keyof Parameters<typeof completeRules>[0]]: Parameters<typeof completeRules>[0][K] | undefined }>,
): Promise<GameStateView> {
  const row = await loadGame(gameId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  ensureHost(aggregate, playerId);
  if (aggregate.game.state !== "lobby") {
    throw new ApiError(409, "invalid_phase", "Rules can be updated only while the game is in lobby.");
  }

  const nextRules = writableRules(aggregate.game.rules);
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      (nextRules as Record<string, unknown>)[key] = value;
    }
  }
  aggregate.game.rules = completeRules(nextRules);
  await saveAndEmit(gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function startGame(gameId: string, playerId: string): Promise<GameStateView> {
  const row = await loadGame(gameId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  ensureHost(aggregate, playerId);
  if (aggregate.game.state !== "lobby") {
    throw new ApiError(409, "invalid_phase", "Game can be started only from lobby.");
  }
  if (aggregate.members.length < 2) {
    throw invalidRequest("At least two players are required to start a game.");
  }

  aggregate.game.state = "active";
  aggregate.game.session_started_at = now;
  aggregate.game.session_ends_at = addSeconds(now, aggregate.game.rules.game_duration_sec);
  const round = createRound(aggregate, now);
  aggregate.rounds.push(round);
  aggregate.current_round_id = round.round_id;
  events.push({ type: "round.phase_changed", round_id: round.round_id, payload: { phase: round.phase, round: roundSummary(round) } });

  await saveAndEmit(gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function startNextRound(gameId: string, playerId: string): Promise<GameStateView> {
  const row = await loadGame(gameId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  ensureHost(aggregate, playerId);
  if (aggregate.game.state !== "active") {
    throw new ApiError(409, "invalid_phase", "Next round can be started only while the game is active.");
  }
  const current = getCurrentRound(aggregate);
  if (!current || current.phase !== "round_complete") {
    throw new ApiError(409, "invalid_phase", "Next round can be started only after a completed round.");
  }
  if (isAtOrPast(now, aggregate.game.session_ends_at)) {
    completeGame(aggregate, now, events);
    await saveAndEmit(gameId, aggregate, events);
    return serializeGameState(aggregate, playerId, now);
  }

  const round = createRound(aggregate, now);
  aggregate.rounds.push(round);
  aggregate.current_round_id = round.round_id;
  events.push({ type: "round.phase_changed", round_id: round.round_id, payload: { phase: round.phase, round: roundSummary(round) } });

  await saveAndEmit(gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function recordLocation(
  roundId: string,
  playerId: string,
  input: {
    coordinate: Coordinate;
    accuracy_m: number;
    recorded_at: string;
    app_state: AppState;
  },
): Promise<{ accepted: true; server_time: string; phase: RoundPhase; zone_status: ZoneStatus | null }> {
  const row = await findGameByRoundId(roundId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  ensureJoined(aggregate, playerId);
  const round = getRoundOrThrow(aggregate, roundId);
  if (!["hiding", "seekers_returning", "hunt_active", "found_pending_confirmation"].includes(round.phase)) {
    throw new ApiError(409, "invalid_phase", "Heartbeats are not accepted in this round phase.");
  }

  round.latest_locations[playerId] = {
    coordinate: input.coordinate,
    accuracy_m: input.accuracy_m,
    recorded_at: input.recorded_at,
    app_state: input.app_state,
    accepted_at: now,
  };

  const role = roleForPlayer(aggregate, playerId);
  events.push({
    type: "player.location_public_updated",
    round_id: round.round_id,
    payload: {
      player_id: playerId,
      round_role: role,
      public_location: input.coordinate,
      location_updated_at: now,
    },
  });

  if (round.phase !== "hiding" && role === "hider") {
    const before = round.zone_status?.breach_state ?? "clear";
    applyHiderZoneRules(aggregate, round, input.coordinate, now);
    const after = round.zone_status?.breach_state ?? "clear";
    events.push({ type: "hider.zone.updated", round_id: round.round_id, payload: { zone_status: round.zone_status } });
    if (before !== after) {
      const type: RealtimeEventType =
        after === "warning"
          ? "hider.breach.warning"
          : after === "countdown"
            ? "hider.breach.countdown_started"
            : "hider.breach.cleared";
      events.push({ type, round_id: round.round_id, payload: { zone_status: round.zone_status } });
    }
  }

  events.push(...advanceClock(aggregate, now).events);
  await saveAndEmit(row.gameId, aggregate, events);

  return {
    accepted: true,
    server_time: now,
    phase: round.phase,
    zone_status: role === "hider" ? round.zone_status : null,
  };
}

export async function drawQuestion(roundId: string, playerId: string): Promise<GameStateView> {
  const row = await findGameByRoundId(roundId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const round = getRoundOrThrow(aggregate, roundId);
  ensureSeeker(aggregate, playerId);
  if (round.phase !== "hunt_active") {
    throw new ApiError(409, "invalid_phase", "Questions can only be drawn during hunt_active.");
  }
  if (activeQuestion(round)) {
    throw new ApiError(409, "question_already_active", "There is already an active unanswered question.");
  }
  const card = round.question_deck.shift();
  if (!card) {
    throw new ApiError(409, "question_not_active", "No question cards remain in this round.");
  }

  const questionRun: InternalQuestionRun = {
    question_run_id: randomUUID(),
    card,
    state: "active",
    answer: null,
    unlock_progress:
      card.unlock_requirement.type === "none"
        ? { status: "not_required", accumulated_dwell_sec: null, satisfied_at: null }
        : { status: "locked", accumulated_dwell_sec: card.unlock_requirement.type === "dwell" ? 0 : null, satisfied_at: null },
    activated_at: now,
    answered_at: null,
    last_unlock_checkin_at: null,
  };
  round.question_runs.push(questionRun);
  events.push({ type: "question.activated", round_id: round.round_id, payload: { question_run: publicQuestionRun(questionRun) } });

  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function unlockQuestion(
  questionRunId: string,
  playerId: string,
  input: {
    coordinate: Coordinate;
    accuracy_m: number;
    recorded_at: string;
    app_state: AppState;
  },
): Promise<{ server_time: string; question_run: QuestionRun }> {
  const { row, round, questionRun } = await findGameByQuestionRunId(questionRunId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const freshRound = getRoundOrThrow(aggregate, round.round_id);
  const freshQuestion = getQuestionRunOrThrow(freshRound, questionRunId);
  ensureSeeker(aggregate, playerId);
  if (freshQuestion.state !== "active" || freshRound.phase !== "hunt_active") {
    throw new ApiError(409, "question_not_active", "Question is not active.");
  }
  const requirement = freshQuestion.card.unlock_requirement;
  if (requirement.type === "none") {
    throw new ApiError(409, "question_locked", "Question has no unlock requirement.");
  }
  if (!requirement.target_coordinate || !requirement.target_radius_m) {
    throw new ApiError(409, "question_locked", "Question unlock requirement is incomplete.");
  }

  const inside = distanceMeters(input.coordinate, requirement.target_coordinate) <= requirement.target_radius_m;
  if (!inside) {
    throw new ApiError(409, "question_locked", "Question unlock location has not been reached.");
  }

  if (requirement.type === "gps_arrival") {
    freshQuestion.unlock_progress = { status: "unlocked", accumulated_dwell_sec: null, satisfied_at: now };
  } else {
    const last = freshQuestion.last_unlock_checkin_at;
    const delta = last ? diffSeconds(input.recorded_at, last) : 0;
    const accumulated = Math.min(
      requirement.required_dwell_sec ?? 0,
      (freshQuestion.unlock_progress.accumulated_dwell_sec ?? 0) + Math.max(delta, 1),
    );
    freshQuestion.last_unlock_checkin_at = input.recorded_at;
    freshQuestion.unlock_progress = {
      status: accumulated >= (requirement.required_dwell_sec ?? 0) ? "unlocked" : "locked",
      accumulated_dwell_sec: accumulated,
      satisfied_at: accumulated >= (requirement.required_dwell_sec ?? 0) ? now : null,
    };
  }

  if (freshQuestion.unlock_progress.status === "unlocked") {
    events.push({ type: "question.unlocked", round_id: freshRound.round_id, payload: { question_run: publicQuestionRun(freshQuestion) } });
  }

  await saveAndEmit(row.gameId, aggregate, events);
  return { server_time: now, question_run: publicQuestionRun(freshQuestion) };
}

export async function answerQuestion(
  questionRunId: string,
  playerId: string,
  answer: QuestionAnswer,
): Promise<GameStateView> {
  const { row, round } = await findGameByQuestionRunId(questionRunId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const freshRound = getRoundOrThrow(aggregate, round.round_id);
  const questionRun = getQuestionRunOrThrow(freshRound, questionRunId);
  ensureHider(aggregate, playerId);
  if (freshRound.phase !== "hunt_active" || questionRun.state !== "active") {
    throw new ApiError(409, "question_not_active", "Question is not active.");
  }
  if (questionRun.unlock_progress.status === "locked") {
    throw new ApiError(409, "question_locked", "Question must be unlocked before it can be answered.");
  }

  questionRun.state = "answered";
  questionRun.answer = answer;
  questionRun.answered_at = now;
  freshRound.region_snapshot = applyAnswerRegion(freshRound.region_snapshot, questionRun.card.answer_regions[answer], now);
  const curse = earnCurseIfPossible(aggregate, freshRound, now);

  events.push({
    type: "question.answered",
    round_id: freshRound.round_id,
    payload: { question_run: publicQuestionRun(questionRun), region_snapshot: freshRound.region_snapshot },
  });
  events.push({ type: "map.regions.updated", round_id: freshRound.round_id, payload: { region_snapshot: freshRound.region_snapshot } });
  if (curse) {
    events.push({ type: "curse.earned", round_id: freshRound.round_id, payload: { curse_instance: curse } });
  }

  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function playCurse(curseInstanceId: string, playerId: string): Promise<GameStateView> {
  const { row, round, curse } = await findGameByCurseInstanceId(curseInstanceId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const freshRound = getRoundOrThrow(aggregate, round.round_id);
  const freshCurse = freshRound.curse_instances.find((candidate) => candidate.curse_instance_id === curse.curse_instance_id);
  ensureHider(aggregate, playerId);
  if (!freshCurse || freshCurse.state !== "available") {
    throw new ApiError(409, "curse_not_available", "Curse card is not available.");
  }

  freshCurse.state = "played";
  freshCurse.played_at = now;
  const effect: CurseEffectState = {
    effect_id: randomUUID(),
    curse_instance_id: freshCurse.curse_instance_id,
    title: freshCurse.definition.title,
    instruction_text: freshCurse.definition.effect_text,
    started_at: now,
    ends_at: addSeconds(now, curseDurationSec(freshCurse.definition.duration_hint)),
    status: "active",
  };
  freshRound.curse_effects.push(effect);
  events.push({ type: "curse.played", round_id: freshRound.round_id, payload: { curse_instance: freshCurse, effect } });

  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function startFoundAttempt(roundId: string, playerId: string): Promise<GameStateView> {
  const row = await findGameByRoundId(roundId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const round = getRoundOrThrow(aggregate, roundId);
  ensureSeeker(aggregate, playerId);
  if (round.phase !== "hunt_active") {
    throw new ApiError(409, "invalid_phase", "Found attempts are allowed only during hunt_active.");
  }
  const seekerLocation = round.latest_locations[playerId]?.coordinate;
  const hiderLocation = round.latest_locations[round.hider_player_id]?.coordinate;
  if (!seekerLocation || !hiderLocation || distanceMeters(seekerLocation, hiderLocation) > aggregate.game.rules.find_confirmation_radius_m) {
    throw new ApiError(422, "find_not_allowed", "Seeker is not close enough to the hider.");
  }

  const foundAttempt: FoundAttempt = {
    found_attempt_id: randomUUID(),
    seeker_player_id: playerId,
    initiated_at: now,
  };
  round.phase = "found_pending_confirmation";
  round.found_attempt = foundAttempt;
  events.push({ type: "found.requested", round_id: round.round_id, payload: { found_attempt: foundAttempt } });
  events.push({ type: "round.phase_changed", round_id: round.round_id, payload: { phase: round.phase, round: roundSummary(round) } });

  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function confirmFound(foundAttemptId: string, playerId: string): Promise<GameStateView> {
  const { row, round } = await findGameByFoundAttemptId(foundAttemptId);
  const now = nowIso();
  const { aggregate, events } = advanceClock(row.aggregate, now);
  const freshRound = getRoundOrThrow(aggregate, round.round_id);
  ensureHider(aggregate, playerId);
  if (freshRound.phase !== "found_pending_confirmation" || freshRound.found_attempt?.found_attempt_id !== foundAttemptId) {
    throw new ApiError(409, "confirmation_not_allowed", "Found attempt is not pending confirmation.");
  }

  completeRound(aggregate, freshRound, "found", now, events);
  events.push({
    type: "found.confirmed",
    round_id: freshRound.round_id,
    payload: { found_attempt: freshRound.found_attempt, round: roundSummary(freshRound) },
  });

  await saveAndEmit(row.gameId, aggregate, events);
  return serializeGameState(aggregate, playerId, now);
}

export async function advanceActiveGames(): Promise<void> {
  const rows = await db.select().from(games).where(eq(games.state, "active"));
  const now = nowIso();
  for (const row of rows) {
    const { aggregate, events } = advanceClock(row.aggregate, now);
    if (events.length > 0) {
      await saveAndEmit(row.gameId, aggregate, events);
    }
  }
}

export function serializeGameState(aggregate: GameAggregate, viewerPlayerId: string, serverTime: string): GameStateView {
  const member = ensureJoined(aggregate, viewerPlayerId);
  const round = getCurrentRound(aggregate);
  const viewerRole = roleForPlayer(aggregate, viewerPlayerId);
  const hideLocations =
    aggregate.game.state === "lobby" ||
    aggregate.game.state === "complete" ||
    round?.phase === "round_complete" ||
    round?.phase === "game_complete";

  return {
    server_time: serverTime,
    viewer_player_id: viewerPlayerId,
    viewer_is_host: member.is_host,
    viewer_round_role: viewerRole,
    game: aggregate.game,
    round: round ? roundSummary(round) : null,
    players: aggregate.members.map((candidate) => playerStateView(candidate, aggregate, viewerPlayerId, hideLocations)),
    region_snapshot: round?.region_snapshot ?? null,
    viewer_private: {
      zone_status: viewerRole === "hider" ? round?.zone_status ?? null : null,
      curse_inventory: viewerRole === "hider" ? round?.curse_instances ?? [] : [],
      active_curse_effects: viewerRole === "seeker" ? activeCurseEffects(round) : [],
    },
  };
}

function advanceClock(aggregate: GameAggregate, now: string): { aggregate: GameAggregate; events: PendingEvent[] } {
  const events: PendingEvent[] = [];
  const round = getCurrentRound(aggregate);
  if (!round || aggregate.game.state !== "active") {
    return { aggregate, events };
  }

  if (isAtOrPast(now, aggregate.game.session_ends_at) && !isRoundComplete(round)) {
    completeRound(aggregate, round, "session_expired", now, events);
    completeGame(aggregate, now, events);
    return { aggregate, events };
  }

  if (round.phase === "hiding" && isAtOrPast(now, round.hiding_ends_at)) {
    ensureBaseCircle(aggregate, round, now);
    round.phase = "seekers_returning";
    events.push({ type: "round.phase_changed", round_id: round.round_id, payload: { phase: round.phase, round: roundSummary(round) } });
  }

  if (round.phase === "seekers_returning" && allSeekersReturned(aggregate, round)) {
    round.phase = "hunt_active";
    round.hunt_started_at = now;
    round.round_ends_at = addSeconds(now, aggregate.game.rules.round_duration_sec);
    events.push({ type: "round.phase_changed", round_id: round.round_id, payload: { phase: round.phase, round: roundSummary(round) } });
  }

  if (round.phase === "hunt_active" && isAtOrPast(now, round.round_ends_at)) {
    completeRound(aggregate, round, "round_expired", now, events);
  }

  if (round.zone_status?.breach_state === "countdown" && isAtOrPast(now, round.zone_status.countdown_ends_at)) {
    const hiderLocation = round.latest_locations[round.hider_player_id]?.coordinate;
    if (hiderLocation && !coordinateInAllCircles(hiderLocation, round.locked_circles)) {
      round.zone_status.breach_state = "forfeited";
      round.zone_status.forfeit_at = now;
      completeRound(aggregate, round, "hider_forfeit", now, events);
      events.push({ type: "round.forfeited", round_id: round.round_id, payload: { round: roundSummary(round) } });
    }
  }

  if (round.phase === "round_complete" && isAtOrPast(now, aggregate.game.session_ends_at)) {
    completeGame(aggregate, now, events);
  }

  return { aggregate, events };
}

function createRound(aggregate: GameAggregate, now: string): RoundAggregate {
  const hider = nextHider(aggregate);
  const regionSnapshot = emptyRegionSnapshot(now, aggregate.game.start_coordinate, aggregate.game.rules.max_hide_distance_from_start_m);
  return {
    round_id: randomUUID(),
    round_number: aggregate.rounds.length + 1,
    phase: "hiding",
    hider_player_id: hider.player_id,
    hiding_ends_at: addSeconds(now, aggregate.game.rules.hide_duration_sec),
    hunt_started_at: null,
    round_ends_at: null,
    completed_at: null,
    found_attempt: null,
    outcome: null,
    question_deck: buildQuestionDeck(regionSnapshot, aggregate.game.start_coordinate),
    question_runs: [],
    curse_deck: buildCurseDeck(),
    curse_instances: [],
    curse_effects: [],
    region_snapshot: regionSnapshot,
    locked_circles: [],
    zone_status: null,
    latest_locations: {},
  };
}

function completeRound(
  aggregate: GameAggregate,
  round: RoundAggregate,
  outcome: Exclude<RoundSummary["outcome"], null>,
  now: string,
  events: PendingEvent[],
) {
  if (isRoundComplete(round)) {
    return;
  }

  round.phase = "round_complete";
  round.outcome = outcome;
  round.completed_at = now;
  aggregate.game.rounds_completed += 1;
  const hider = aggregate.members.find((member) => member.player_id === round.hider_player_id);
  if (hider) {
    hider.hidden_rounds_completed += 1;
    hider.score_total_hidden_sec += round.hunt_started_at ? diffSeconds(now, round.hunt_started_at) : 0;
  }
  events.push({ type: "round.completed", round_id: round.round_id, payload: { round: roundSummary(round), players: aggregate.members.map(publicPlayer) } });
}

function completeGame(aggregate: GameAggregate, now: string, events: PendingEvent[]) {
  if (aggregate.game.state === "complete") {
    return;
  }
  aggregate.game.state = "complete";
  const round = getCurrentRound(aggregate);
  if (round && round.phase !== "round_complete") {
    round.phase = "game_complete";
  }
  events.push({ type: "game.completed", round_id: round?.round_id ?? null, payload: { game: aggregate.game, players: aggregate.members.map(publicPlayer), completed_at: now } });
}

function ensureBaseCircle(aggregate: GameAggregate, round: RoundAggregate, now: string) {
  if (round.locked_circles.some((circle) => circle.kind === "base")) {
    return;
  }
  const hiderLocation = round.latest_locations[round.hider_player_id]?.coordinate ?? aggregate.game.start_coordinate;
  const baseCircle: LockedHidingCircle = {
    center: hiderLocation,
    radius_m: aggregate.game.rules.initial_hider_radius_m,
    locked_at: now,
    kind: "base",
  };
  round.locked_circles.push(baseCircle);
  round.zone_status = buildZoneStatus(round, null, "clear", null, null);
}

function applyHiderZoneRules(aggregate: GameAggregate, round: RoundAggregate, hiderLocation: Coordinate, now: string) {
  ensureBaseCircle(aggregate, round, now);
  const nearestDistance = nearestSeekerDistance(round, aggregate);
  const inside = coordinateInAllCircles(hiderLocation, round.locked_circles);
  const currentSmallest = currentSmallestRadius(round);

  if (inside) {
    const candidateRadius = Math.max(
      aggregate.game.rules.min_hider_radius_m,
      Math.min(currentSmallest, shrinkRadiusFromNearestDistance(nearestDistance ?? Number.POSITIVE_INFINITY)),
    );
    if (candidateRadius < currentSmallest) {
      round.locked_circles.push({
        center: hiderLocation,
        radius_m: Math.round(candidateRadius),
        locked_at: now,
        kind: "shrink",
      });
    }
    round.zone_status = buildZoneStatus(round, nearestDistance, "clear", null, null);
    return;
  }

  if ((nearestDistance ?? Number.POSITIVE_INFINITY) <= 100) {
    const countdownEndsAt = round.zone_status?.breach_state === "countdown"
      ? round.zone_status.countdown_ends_at
      : addSeconds(now, aggregate.game.rules.warning_countdown_sec);
    round.zone_status = buildZoneStatus(round, nearestDistance, "countdown", countdownEndsAt, null);
    return;
  }

  round.zone_status = buildZoneStatus(round, nearestDistance, "warning", null, null);
}

function buildZoneStatus(
  round: RoundAggregate,
  nearestSeekerDistanceM: number | null,
  breachState: ZoneStatus["breach_state"],
  countdownEndsAt: string | null,
  forfeitAt: string | null,
): ZoneStatus {
  const currentSmallest = currentSmallestRadius(round);
  return {
    locked_circles: round.locked_circles,
    current_smallest_radius_m: currentSmallest,
    nearest_seeker_distance_m: nearestSeekerDistanceM === null || !Number.isFinite(nearestSeekerDistanceM) ? null : Math.round(nearestSeekerDistanceM),
    breach_state: breachState,
    countdown_ends_at: countdownEndsAt,
    forfeit_at: forfeitAt,
    warning_threshold_distance_m: currentSmallest * 4,
  };
}

function allSeekersReturned(aggregate: GameAggregate, round: RoundAggregate): boolean {
  const seekers = aggregate.members.filter((member) => member.player_id !== round.hider_player_id);
  return seekers.every((member) => {
    const location = round.latest_locations[member.player_id]?.coordinate;
    return Boolean(
      location &&
        coordinateInCircle(location, {
          center: aggregate.game.start_coordinate,
          radius_m: aggregate.game.rules.start_zone_radius_m,
          locked_at: round.hiding_ends_at,
          kind: "base",
        }),
    );
  });
}

function nearestSeekerDistance(round: RoundAggregate, aggregate: GameAggregate): number | null {
  const distances = aggregate.members
    .filter((member) => member.player_id !== round.hider_player_id)
    .map((member) => round.latest_locations[member.player_id]?.coordinate)
    .filter((coordinate): coordinate is Coordinate => Boolean(coordinate))
    .map((coordinate) => {
      const hiderLocation = round.latest_locations[round.hider_player_id]?.coordinate;
      return hiderLocation ? distanceMeters(hiderLocation, coordinate) : Number.POSITIVE_INFINITY;
    });

  return distances.length ? Math.min(...distances) : null;
}

function activeQuestion(round: RoundAggregate): InternalQuestionRun | null {
  return round.question_runs.find((run) => run.state === "active") ?? null;
}

function getQuestionRunOrThrow(round: RoundAggregate, questionRunId: string): InternalQuestionRun {
  const questionRun = round.question_runs.find((run) => run.question_run_id === questionRunId);
  if (!questionRun) {
    throw new ApiError(404, "not_found", "Question run was not found.");
  }
  return questionRun;
}

function earnCurseIfPossible(aggregate: GameAggregate, round: RoundAggregate, now: string): CurseInstance | null {
  const inventory = round.curse_instances.filter((curse) => curse.state === "available");
  if (inventory.length >= aggregate.game.rules.hider_inventory_slots) {
    return null;
  }
  const definition = round.curse_deck.shift();
  if (!definition) {
    return null;
  }
  const curse: CurseInstance = {
    curse_instance_id: randomUUID(),
    definition,
    state: "available",
    earned_at: now,
    played_at: null,
  };
  round.curse_instances.push(curse);
  return curse;
}

function publicQuestionRun(run: InternalQuestionRun): QuestionRun {
  return {
    question_run_id: run.question_run_id,
    card: {
      question_card_id: run.card.question_card_id,
      title: run.card.title,
      prompt: run.card.prompt,
      subtitle: run.card.subtitle,
      unlock_requirement: run.card.unlock_requirement,
    },
    state: run.state,
    answer: run.answer,
    unlock_progress: run.unlock_progress,
    activated_at: run.activated_at,
    answered_at: run.answered_at,
  };
}

function roundSummary(round: RoundAggregate): RoundSummary {
  return {
    round_id: round.round_id,
    round_number: round.round_number,
    phase: round.phase,
    hider_player_id: round.hider_player_id,
    hiding_ends_at: round.hiding_ends_at,
    hunt_started_at: round.hunt_started_at,
    round_ends_at: round.round_ends_at,
    completed_at: round.completed_at,
    active_question: activeQuestion(round) ? publicQuestionRun(activeQuestion(round) as InternalQuestionRun) : null,
    found_attempt: round.found_attempt,
    outcome: round.outcome,
    question_deck_remaining_count: round.question_deck.length,
  };
}

function playerStateView(member: GameMember, aggregate: GameAggregate, viewerPlayerId: string, hideLocations: boolean): PlayerStateView {
  const round = getCurrentRound(aggregate);
  const viewerRole = roleForPlayer(aggregate, viewerPlayerId);
  const memberRole = roleForPlayer(aggregate, member.player_id);
  const location = round?.latest_locations[member.player_id] ?? null;
  const showLocation =
    !hideLocations &&
    Boolean(location) &&
    ((viewerRole === "seeker" && memberRole === "seeker") || (viewerRole === "hider" && member.player_id === viewerPlayerId));

  return {
    player: publicPlayer(member),
    round_role: memberRole,
    score_total_hidden_sec: member.score_total_hidden_sec,
    public_location: showLocation ? location?.coordinate ?? null : null,
    location_updated_at: showLocation ? location?.accepted_at ?? null : null,
  };
}

function roleForPlayer(aggregate: GameAggregate, playerId: string): RoundRole {
  const round = getCurrentRound(aggregate);
  if (!round || aggregate.game.state === "lobby" || round.phase === "lobby") {
    return "lobby";
  }
  return round.hider_player_id === playerId ? "hider" : "seeker";
}

function activeCurseEffects(round: RoundAggregate | null): CurseEffectState[] {
  const now = nowIso();
  return (round?.curse_effects ?? []).filter((effect) => effect.status === "active" && !isAtOrPast(now, effect.ends_at));
}

function publicPlayer(member: GameMember) {
  return {
    player_id: member.player_id,
    display_name: member.display_name,
    palette: member.palette,
    is_host: member.is_host,
  };
}

function toMember(player: PlayerProfile, isHost: boolean, index: number, now: string): GameMember {
  return {
    player_id: player.player_id,
    display_name: player.display_name,
    palette: palettes[index % palettes.length] ?? "ember",
    is_host: isHost,
    joined_at: now,
    score_total_hidden_sec: 0,
    hidden_rounds_completed: 0,
  };
}

function nextHider(aggregate: GameAggregate): GameMember {
  return [...aggregate.members].sort((a, b) => {
    const roundDelta = a.hidden_rounds_completed - b.hidden_rounds_completed;
    if (roundDelta !== 0) return roundDelta;
    return new Date(a.joined_at).getTime() - new Date(b.joined_at).getTime();
  })[0] as GameMember;
}

function writableRules(rules: GameRules): Parameters<typeof completeRules>[0] {
  return {
    game_duration_sec: rules.game_duration_sec,
    hide_duration_sec: rules.hide_duration_sec,
    round_duration_sec: rules.round_duration_sec,
    max_hide_distance_from_start_m: rules.max_hide_distance_from_start_m,
    allowed_transport_modes: rules.allowed_transport_modes,
    hider_inventory_slots: rules.hider_inventory_slots,
  };
}

function currentSmallestRadius(round: RoundAggregate): number {
  return Math.min(...round.locked_circles.map((circle) => circle.radius_m));
}

function isRoundComplete(round: RoundAggregate): boolean {
  return round.phase === "round_complete" || round.phase === "game_complete";
}

function curseDurationSec(durationHint: string): number {
  const match = /^(\d+)s$/.exec(durationHint);
  return match?.[1] ? Number(match[1]) : 60;
}

function getCurrentRound(aggregate: GameAggregate): RoundAggregate | null {
  return aggregate.current_round_id
    ? aggregate.rounds.find((round) => round.round_id === aggregate.current_round_id) ?? null
    : null;
}

function getRoundOrThrow(aggregate: GameAggregate, roundId: string): RoundAggregate {
  const round = aggregate.rounds.find((candidate) => candidate.round_id === roundId);
  if (!round) {
    throw new ApiError(404, "not_found", "Round was not found.");
  }
  return round;
}

function ensureJoined(aggregate: GameAggregate, playerId: string): GameMember {
  const member = aggregate.members.find((candidate) => candidate.player_id === playerId);
  if (!member) {
    throw new ApiError(403, "not_joined", "Player has not joined this game.");
  }
  return member;
}

function ensureHost(aggregate: GameAggregate, playerId: string) {
  const member = ensureJoined(aggregate, playerId);
  if (!member.is_host) {
    throw forbidden();
  }
}

function ensureHider(aggregate: GameAggregate, playerId: string) {
  ensureJoined(aggregate, playerId);
  if (roleForPlayer(aggregate, playerId) !== "hider") {
    throw forbidden();
  }
}

function ensureSeeker(aggregate: GameAggregate, playerId: string) {
  ensureJoined(aggregate, playerId);
  if (roleForPlayer(aggregate, playerId) !== "seeker") {
    throw forbidden();
  }
}

async function loadGame(gameId: string): Promise<GameRow> {
  const row = await db.query.games.findFirst({
    where: eq(games.gameId, gameId),
  });
  if (!row) {
    throw notFound("Game was not found.");
  }
  return row;
}

async function findGameByRoundId(roundId: string): Promise<GameRow> {
  const rows = await db.select().from(games);
  const row = rows.find((candidate) => candidate.aggregate.rounds.some((round) => round.round_id === roundId));
  if (!row) {
    throw notFound("Round was not found.");
  }
  return row;
}

async function findGameByQuestionRunId(questionRunId: string): Promise<{
  row: GameRow;
  round: RoundAggregate;
  questionRun: InternalQuestionRun;
}> {
  const rows = await db.select().from(games);
  for (const row of rows) {
    for (const round of row.aggregate.rounds) {
      const questionRun = round.question_runs.find((candidate) => candidate.question_run_id === questionRunId);
      if (questionRun) {
        return { row, round, questionRun };
      }
    }
  }
  throw notFound("Question run was not found.");
}

async function findGameByCurseInstanceId(curseInstanceId: string): Promise<{
  row: GameRow;
  round: RoundAggregate;
  curse: CurseInstance;
}> {
  const rows = await db.select().from(games);
  for (const row of rows) {
    for (const round of row.aggregate.rounds) {
      const curse = round.curse_instances.find((candidate) => candidate.curse_instance_id === curseInstanceId);
      if (curse) {
        return { row, round, curse };
      }
    }
  }
  throw notFound("Curse instance was not found.");
}

async function findGameByFoundAttemptId(foundAttemptId: string): Promise<{
  row: GameRow;
  round: RoundAggregate;
  foundAttempt: FoundAttempt;
}> {
  const rows = await db.select().from(games);
  for (const row of rows) {
    for (const round of row.aggregate.rounds) {
      if (round.found_attempt?.found_attempt_id === foundAttemptId) {
        return { row, round, foundAttempt: round.found_attempt };
      }
    }
  }
  throw notFound("Found attempt was not found.");
}

async function saveAndEmit(gameId: string, aggregate: GameAggregate, events: PendingEvent[]) {
  await db
    .update(games)
    .set({ aggregate, state: aggregate.game.state, updatedAt: new Date() })
    .where(eq(games.gameId, gameId));
  await emitEvents(gameId, aggregate, events);
}

async function emitEvents(gameId: string, aggregate: GameAggregate, events: PendingEvent[]) {
  for (const event of events) {
    const [row] = await db
      .update(games)
      .set({ sequence: sql`${games.sequence} + 1` })
      .where(eq(games.gameId, gameId))
      .returning({ sequence: games.sequence });
    const sequence = row?.sequence ?? 1;
    const envelope: RealtimeEventEnvelope = {
      event_id: randomUUID(),
      sequence,
      type: event.type,
      game_id: gameId,
      round_id: event.round_id,
      occurred_at: nowIso(),
      payload: event.payload,
    };
    await db.insert(realtimeEvents).values({
      eventId: envelope.event_id,
      gameId,
      sequence,
      event: envelope,
    });
    for (const listener of realtimeListeners) {
      listener(envelope, aggregate);
    }
  }
}

async function uniqueInviteCode(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = randomBytes(5).toString("base64url").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 8);
    const existing = await db.query.games.findFirst({ where: eq(games.inviteCode, code) });
    if (!existing) {
      return code;
    }
  }
  return randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
}

function inviteLink(inviteToken: string): string {
  return `${config.inviteBaseUrl}/${inviteToken}`;
}
