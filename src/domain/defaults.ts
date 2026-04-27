import type { GameRules, NotificationPreferences, Palette } from "./types.js";

export const defaultNotificationPreferences: NotificationPreferences = {
  round_started: true,
  question_answered: true,
  curse_played: true,
  found_requested: true,
  game_completed: true,
};

export const defaultGameRules = {
  start_zone_radius_m: 100,
  initial_hider_radius_m: 5000,
  min_hider_radius_m: 3,
  warning_countdown_sec: 10,
  find_confirmation_radius_m: 25,
};

export const palettes: Palette[] = ["ember", "sky", "lime", "gold"];
