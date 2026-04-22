import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { players } from "../db/schema.js";
import { notFound } from "../domain/errors.js";
import type { NotificationPreferences, PlayerProfile } from "../domain/types.js";
import { toPlayerProfile } from "../auth/authService.js";

export async function getProfile(playerId: string): Promise<PlayerProfile> {
  const player = await db.query.players.findFirst({
    where: eq(players.playerId, playerId),
  });
  if (!player) {
    throw notFound("Player profile was not found.");
  }
  return toPlayerProfile(player);
}

export async function updateProfile(
  playerId: string,
  input: {
    display_name?: string | undefined;
    avatar_url?: string | null | undefined;
    notification_preferences?: NotificationPreferences | undefined;
  },
): Promise<PlayerProfile> {
  const set: Partial<typeof players.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.display_name !== undefined) {
    set.displayName = input.display_name;
  }
  if (input.avatar_url !== undefined) {
    set.avatarUrl = input.avatar_url;
  }
  if (input.notification_preferences !== undefined) {
    set.notificationPreferences = input.notification_preferences;
  }

  const [player] = await db
    .update(players)
    .set(set)
    .where(eq(players.playerId, playerId))
    .returning();

  if (!player) {
    throw notFound("Player profile was not found.");
  }

  return toPlayerProfile(player);
}
