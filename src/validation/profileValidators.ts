import z from 'zod';
import { notificationPreferencesSchema } from '../domain/validation.js';

export const patchMeSchema = z.object({
  display_name: z.string().trim().min(1).max(32).optional(),
  avatar_url: z.url().nullable().optional(),
  notification_preferences: notificationPreferencesSchema.optional(),
})
  .strict();