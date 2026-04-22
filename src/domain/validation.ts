import { z } from "zod";
import { readonlyRuleDefaults } from "./defaults.js";
import { ApiError, type ApiErrorCode } from "./errors.js";
import type { GameRules, GameRulesWrite, NotificationPreferences } from "./types.js";

export const coordinateSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export const notificationPreferencesSchema = z.object({
  round_started: z.boolean(),
  question_answered: z.boolean(),
  curse_played: z.boolean(),
  found_requested: z.boolean(),
  game_completed: z.boolean(),
}) satisfies z.ZodType<NotificationPreferences>;

export const transportModeSchema = z.enum(["foot", "bike", "car", "transit"]);

export const gameRulesWriteSchema = z.object({
  game_duration_sec: z.number().int().min(300).max(21600),
  hide_duration_sec: z.number().int().min(10).max(1800),
  round_duration_sec: z.number().int().min(60).max(7200),
  max_hide_distance_from_start_m: z.number().int().min(500).max(50000),
  allowed_transport_modes: z
    .array(transportModeSchema)
    .nonempty()
    .refine((modes) => new Set(modes).size === modes.length, "Must contain unique transport modes."),
  hider_inventory_slots: z.number().int().min(1).max(5),
}) satisfies z.ZodType<GameRulesWrite>;

export const gameRulesPatchSchema = gameRulesWriteSchema.partial().strict();

export const authAppleExchangeSchema = z.object({
  identity_token: z.string().min(1),
  authorization_code: z.string().min(1),
  display_name_hint: z.string().trim().max(32).optional(),
});

export const passwordSignupSchema = z.object({
  email: z.email(),
  password: z.string().min(3).max(64),
  displayName: z.string().min(3).max(32)
})

export const patchMeSchema = z
  .object({
    display_name: z.string().trim().min(1).max(32).optional(),
    avatar_url: z.string().url().nullable().optional(),
    notification_preferences: notificationPreferencesSchema.optional(),
  })
  .strict();

export const createGameSchema = z.object({
  title: z.string().trim().min(1).max(64),
  start_coordinate: coordinateSchema,
  rules: gameRulesWriteSchema,
});

export const joinGameSchema = z
  .object({
    invite_code: z.string().trim().min(1).nullable().optional(),
    invite_token: z.string().trim().min(1).nullable().optional(),
  })
  .refine((value) => Boolean(value.invite_code) !== Boolean(value.invite_token), {
    message: "Exactly one of invite_code or invite_token is required.",
  });

export const locationHeartbeatSchema = z.object({
  coordinate: coordinateSchema,
  accuracy_m: z.number().min(0),
  recorded_at: z.string().datetime({ offset: true }),
  app_state: z.enum(["foreground", "background"]),
});

export const questionAnswerSchema = z.object({
  answer: z.enum(["yes", "no"]),
});

export const emptyObjectSchema = z.object({}).strict();

export function completeRules(rules: GameRulesWrite): GameRules {
  return { ...rules, ...readonlyRuleDefaults };
}

export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, code: ApiErrorCode = "invalid_request"): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiError(422, code, "Request validation failed.", {
    issues: parsed.error.issues,
  });
}
