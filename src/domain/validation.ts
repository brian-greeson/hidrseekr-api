import { z } from "zod";
import { ApiError, type ApiErrorCode } from "./errors.js";
import type { GameRules, GameRulesWrite, NotificationPreferences } from "./types.js";
import { secsPerDay } from '../utils/general.js';



export const notificationPreferencesSchema = z.object({
  round_started: z.boolean(),
  question_answered: z.boolean(),
  curse_played: z.boolean(),
  found_requested: z.boolean(),
  game_completed: z.boolean(),
}) satisfies z.ZodType<NotificationPreferences>;



// export const gameRulesPatchSchema = gameRulesWriteSchema.partial().strict();

export const authAppleExchangeSchema = z.object({
  identity_token: z.string().min(1),
  authorization_code: z.string().min(1),
  display_name_hint: z.string().trim().max(32).optional(),
});

export const passwordLoginSchema = z.object({
  email: z.email(),
  password: z.string().min(3).max(64),
})

export const passwordSignupSchema = z.object({
  email: z.email(),
  password: z.string().min(3).max(64),
  displayName: z.string().min(3).max(32)
})






// export const joinGameSchema = z
//   .object({
//     invite_code: z.string().trim().min(1).nullable().optional(),
//     invite_token: z.string().trim().min(1).nullable().optional(),
//   })
//   .refine((value) => Boolean(value.invite_code) !== Boolean(value.invite_token), {
//     message: "Exactly one of invite_code or invite_token is required.",
//   });

// export const locationHeartbeatSchema = z.object({
//   coordinate: coordinateSchema,
//   accuracy_m: z.number().min(0),
//   recorded_at: z.string().datetime({ offset: true }),
//   app_state: z.enum(["foreground", "background"]),
// });

// export const questionAnswerSchema = z.object({
//   answer: z.enum(["yes", "no"]),
// });

// export const emptyObjectSchema = z.object({}).strict();


export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, code: ApiErrorCode = "invalid_request"): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiError(422, code, "Request validation failed.", {
    issues: parsed.error.issues,
  });
}
