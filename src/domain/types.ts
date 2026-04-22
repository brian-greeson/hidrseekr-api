export type Id = string;

export type Coordinate = {
  latitude: number;
  longitude: number;
};

export type NotificationPreferences = {
  round_started: boolean;
  question_answered: boolean;
  curse_played: boolean;
  found_requested: boolean;
  game_completed: boolean;
};

export type PlayerProfile = {
  player_id: Id;
  display_name: string;
  avatar_url: string | null;
  notification_preferences: NotificationPreferences;
  created_at: string;
  updated_at: string;
};

export type TransportMode = "foot" | "bike" | "car" | "transit";
export type GameState = "lobby" | "active" | "complete";
export type Palette = "ember" | "sky" | "lime" | "gold";
export type RoundRole = "lobby" | "hider" | "seeker";
export type RoundPhase =
  | "lobby"
  | "hiding"
  | "seekers_returning"
  | "hunt_active"
  | "found_pending_confirmation"
  | "round_complete"
  | "game_complete";
export type RoundOutcome = "found" | "hider_forfeit" | "round_expired" | "session_expired" | null;
export type UnlockRequirementType = "none" | "gps_arrival" | "dwell";
export type UnlockStatus = "not_required" | "locked" | "unlocked";
export type QuestionRunState = "active" | "answered";
export type QuestionAnswer = "yes" | "no";
export type CurseInstanceState = "available" | "played";
export type CurseEffectStatus = "active" | "completed" | "expired";
export type BreachState = "clear" | "warning" | "countdown" | "forfeited";
export type LockedHidingCircleKind = "base" | "shrink";
export type AppState = "foreground" | "background";

export type GameRulesWrite = {
  game_duration_sec: number;
  hide_duration_sec: number;
  round_duration_sec: number;
  max_hide_distance_from_start_m: number;
  allowed_transport_modes: TransportMode[];
  hider_inventory_slots: number;
};

export type GameRules = GameRulesWrite & {
  start_zone_radius_m: number;
  initial_hider_radius_m: number;
  min_hider_radius_m: number;
  warning_countdown_sec: number;
  find_confirmation_radius_m: number;
};

export type GameSummary = {
  game_id: Id;
  title: string;
  invite_code: string;
  invite_link: string;
  host_player_id: Id;
  state: GameState;
  rules: GameRules;
  start_coordinate: Coordinate;
  created_at: string;
  session_started_at: string | null;
  session_ends_at: string | null;
  rounds_completed: number;
};

export type PlayerSummary = {
  player_id: Id;
  display_name: string;
  palette: Palette;
  is_host: boolean;
};

export type GeoJSONGeometry = {
  type: "Polygon" | "MultiPolygon";
  coordinates: unknown[];
};

export type RegionSnapshot = {
  updated_at: string;
  version: number;
  play_area: GeoJSONGeometry;
  excluded_regions: GeoJSONGeometry[];
  remaining_regions: GeoJSONGeometry[];
};

export type UnlockRequirement = {
  type: UnlockRequirementType;
  description: string;
  target_coordinate: Coordinate | null;
  target_radius_m: number | null;
  required_dwell_sec: number | null;
};

export type UnlockProgress = {
  status: UnlockStatus;
  accumulated_dwell_sec: number | null;
  satisfied_at: string | null;
};

export type QuestionCardDefinition = {
  question_card_id: Id;
  title: string;
  prompt: string;
  subtitle: string;
  unlock_requirement: UnlockRequirement;
};

export type InternalQuestionCardDefinition = QuestionCardDefinition & {
  answer_regions: Record<QuestionAnswer, GeoJSONGeometry>;
};

export type QuestionRun = {
  question_run_id: Id;
  card: QuestionCardDefinition;
  state: QuestionRunState;
  answer: QuestionAnswer | null;
  unlock_progress: UnlockProgress;
  activated_at: string;
  answered_at: string | null;
};

export type InternalQuestionRun = QuestionRun & {
  card: InternalQuestionCardDefinition;
  last_unlock_checkin_at: string | null;
};

export type CurseCardDefinition = {
  curse_card_id: Id;
  title: string;
  effect_text: string;
  duration_hint: string;
};

export type CurseInstance = {
  curse_instance_id: Id;
  definition: CurseCardDefinition;
  state: CurseInstanceState;
  earned_at: string;
  played_at: string | null;
};

export type CurseEffectState = {
  effect_id: Id;
  curse_instance_id: Id;
  title: string;
  instruction_text: string;
  started_at: string;
  ends_at: string;
  status: CurseEffectStatus;
};

export type LockedHidingCircle = {
  center: Coordinate;
  radius_m: number;
  locked_at: string;
  kind: LockedHidingCircleKind;
};

export type ZoneStatus = {
  locked_circles: LockedHidingCircle[];
  current_smallest_radius_m: number;
  nearest_seeker_distance_m: number | null;
  breach_state: BreachState;
  countdown_ends_at: string | null;
  forfeit_at: string | null;
  warning_threshold_distance_m: number;
};

export type FoundAttempt = {
  found_attempt_id: Id;
  seeker_player_id: Id;
  initiated_at: string;
};

export type RoundSummary = {
  round_id: Id;
  round_number: number;
  phase: RoundPhase;
  hider_player_id: Id;
  hiding_ends_at: string;
  hunt_started_at: string | null;
  round_ends_at: string | null;
  completed_at: string | null;
  active_question: QuestionRun | null;
  found_attempt: FoundAttempt | null;
  outcome: RoundOutcome;
  question_deck_remaining_count: number;
};

export type ViewerPrivateState = {
  zone_status: ZoneStatus | null;
  curse_inventory: CurseInstance[];
  active_curse_effects: CurseEffectState[];
};

export type PlayerStateView = {
  player: PlayerSummary;
  round_role: RoundRole;
  score_total_hidden_sec: number;
  public_location: Coordinate | null;
  location_updated_at: string | null;
};

export type GameStateView = {
  server_time: string;
  viewer_player_id: Id;
  viewer_is_host: boolean;
  viewer_round_role: RoundRole;
  game: GameSummary;
  round: RoundSummary | null;
  players: PlayerStateView[];
  region_snapshot: RegionSnapshot | null;
  viewer_private: ViewerPrivateState;
};

export type LocationRecord = {
  coordinate: Coordinate;
  accuracy_m: number;
  recorded_at: string;
  app_state: AppState;
  accepted_at: string;
};

export type GameMember = PlayerSummary & {
  joined_at: string;
  score_total_hidden_sec: number;
  hidden_rounds_completed: number;
};

export type RoundAggregate = {
  round_id: Id;
  round_number: number;
  phase: RoundPhase;
  hider_player_id: Id;
  hiding_ends_at: string;
  hunt_started_at: string | null;
  round_ends_at: string | null;
  completed_at: string | null;
  found_attempt: FoundAttempt | null;
  outcome: RoundOutcome;
  question_deck: InternalQuestionCardDefinition[];
  question_runs: InternalQuestionRun[];
  curse_deck: CurseCardDefinition[];
  curse_instances: CurseInstance[];
  curse_effects: CurseEffectState[];
  region_snapshot: RegionSnapshot;
  locked_circles: LockedHidingCircle[];
  zone_status: ZoneStatus | null;
  latest_locations: Record<Id, LocationRecord>;
};

export type GameAggregate = {
  game: GameSummary;
  members: GameMember[];
  current_round_id: Id | null;
  rounds: RoundAggregate[];
};

export type RealtimeEventType =
  | "player.joined"
  | "player.left"
  | "round.phase_changed"
  | "player.location_public_updated"
  | "question.activated"
  | "question.unlocked"
  | "question.answered"
  | "map.regions.updated"
  | "hider.zone.updated"
  | "hider.breach.warning"
  | "hider.breach.countdown_started"
  | "hider.breach.cleared"
  | "curse.earned"
  | "curse.played"
  | "found.requested"
  | "found.confirmed"
  | "round.forfeited"
  | "round.completed"
  | "game.completed";

export type RealtimeEventEnvelope = {
  event_id: Id;
  sequence: number;
  type: RealtimeEventType;
  game_id: Id;
  round_id: Id | null;
  occurred_at: string;
  payload: unknown;
};
