import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { eq } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "../db/client.js";
import { appSessions, players } from "../db/schema.js";
import { config } from "../config.js";
import { defaultNotificationPreferences } from "../domain/defaults.js";
import { ApiError, invalidRequest, notFound, serverError, unauthorized } from "../domain/errors.js";
import type { PlayerProfile } from "../domain/types.js";
import type { InsertPlayer, PlayerRow } from '../db/types.js';

const appleJwks = createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys"));
const jwtSecret = new TextEncoder().encode(config.jwtSecret);
const accessTokenTtlSec = 24 * 60 * 60;

type LoginResponse = {
  access_token: string,
  token_type: "Bearer",
  expires_at: string,
  profile: PlayerProfile
}

export async function exchangeAppleCredentials(input: {
  identity_token: string;
  authorization_code: string;
}): Promise<LoginResponse> {
  const appleClaims = await verifyAppleIdentityToken(input.identity_token);
  const appleSubject = appleClaims.sub;
  const email: string = appleClaims.email as string ?? "";

  if (!appleSubject) {
    throw unauthorized("Apple identity token is missing a subject.");
  }

  const existing = await db.query.players.findFirst({
    where: { appleSubject },
  });

  const now = new Date();
  let player: PlayerRow | undefined

  if (existing) {
    if (existing.email !== email) {
      [player] = await db
        .update(players)
        .set({
          email,
          lastLogin: now,
          updatedAt: now
        })
        .where(eq(players.playerId, existing.playerId))
        .returning()
    } else {
      [player] = await db
        .update(players)
        .set({
          lastLogin: now,
        })
        .where(eq(players.playerId, existing.playerId))
        .returning()
    }
  } else {
    [player] = await db
      .insert(players)
      .values({
        appleSubject,
        displayName: "Player" + randomBytes(8).toString('hex'),
        avatarUrl: null,
        email,
        notificationPreferences: defaultNotificationPreferences,
      })
      .returning();
  }

  if (!player) {
    throw new Error("Failed to upsert player profile.");
  }

  const expiresAt = new Date(Date.now() + accessTokenTtlSec * 1000);
  const [session] = await db
    .insert(appSessions)
    .values({ playerId: player.playerId, expiresAt })
    .returning();

  if (!session) {
    throw new Error("Failed to create app session.");
  }

  return {
    access_token: await signAccessToken(player.playerId, session.sessionId, expiresAt),
    token_type: "Bearer",
    expires_at: expiresAt.toISOString(),
    profile: toPlayerProfile(player),
  };
}

export async function authenticateAccessToken(accessToken: string): Promise<PlayerProfile> {
  try {
    const verified = await jwtVerify(accessToken, jwtSecret, {
      issuer: "hidrseekr-api",
      audience: "hidrseekr-app",
    });
    const playerId = verified.payload.sub;
    const sessionId = verified.payload.sid;
    if (!playerId || typeof sessionId !== "string") {
      throw unauthorized("Access token is missing required claims.");
    }

    const session = await db.query.appSessions.findFirst({
      where: { sessionId },
    });
    if (!session || session.playerId !== playerId || session.expiresAt <= new Date()) {
      throw unauthorized("Access token session is invalid or expired.");
    }

    const player = await db.query.players.findFirst({
      where: { playerId },
    });
    if (!player) {
      throw unauthorized("Access token player does not exist.");
    }

    return toPlayerProfile(player);
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw unauthorized("Access token is invalid or expired.");
  }
}

export function toPlayerProfile(player: PlayerRow): PlayerProfile {
  return {
    player_id: player.playerId,
    display_name: player.displayName,
    avatar_url: player.avatarUrl,
    notification_preferences: player.notificationPreferences,
    created_at: player.createdAt.toISOString(),
    updated_at: player.updatedAt.toISOString(),
  };
}


export async function passwordLogin(input: { email: string, password: string }): Promise<LoginResponse> {
  const player = await db.query.players.findFirst({
    where: { email: input.email }
  })
  if (!player) {
    throw notFound("Player does not exist.");
  }

  // TODO: Validate password

  const expiresAt = new Date(Date.now() + accessTokenTtlSec * 1000);
  const [session] = await db
    .insert(appSessions)
    .values({ playerId: player.playerId, expiresAt })
    .returning();

  if (!session) {
    throw new Error("Failed to create app session.");
  }

  return {
    access_token: await signAccessToken(player.playerId, session.sessionId, expiresAt),
    token_type: "Bearer",
    expires_at: expiresAt.toISOString(),
    profile: toPlayerProfile(player),
  };
}

export async function passwordSignup(input: {
  email: string;
  password: string;
  displayName: string;
}) {
  if (!input.email) {
    throw invalidRequest("Missing required");
  }
  const exists = await db.query.players.findFirst({ where: { email: input.email } });

  if (exists) {
    throw unauthorized("Player alread exists."); // TODO: obfuscate
  }
  if (!input.displayName) {
    input.displayName = input.email;
  }

  const newPlayerInput: InsertPlayer = {
    notificationPreferences: defaultNotificationPreferences,
    ...input
  }
  const [player] = (await db.insert(players).values(newPlayerInput).returning());
  if (!player) {
    return serverError("unable to create player");
  }
  return toPlayerProfile(player);
}

async function verifyAppleIdentityToken(identityToken: string) {
  const verified = await jwtVerify(identityToken, appleJwks, {
    issuer: "https://appleid.apple.com",
    audience: config.appleClientIds,
  });

  return verified.payload;
}

async function signAccessToken(playerId: string, sessionId: string, expiresAt: Date): Promise<string> {
  return new SignJWT({ sid: sessionId, jti: randomUUID() })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("hidrseekr-api")
    .setAudience("hidrseekr-app")
    .setSubject(playerId)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(jwtSecret);
}
