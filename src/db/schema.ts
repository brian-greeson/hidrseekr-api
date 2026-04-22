import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { GameAggregate, NotificationPreferences, RealtimeEventEnvelope } from "../domain/types.js";
const metaData = {
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
}

export const players = pgTable("players", {
  playerId: uuid("player_id").primaryKey().defaultRandom(),
  appleSubject: text("apple_subject").unique(),
  displayName: text("display_name").notNull(),
  avatarUrl: text("avatar_url"),
  notificationPreferences: jsonb("notification_preferences")
    .$type<NotificationPreferences>()
    .notNull(),
  email: text("email"),
  ...metaData
});

export const appSessions = pgTable("app_sessions", {
  sessionId: uuid("session_id").primaryKey().defaultRandom(),
  playerId: uuid("player_id")
    .notNull()
    .references(() => players.playerId, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
},
  (table) => [
    index("app_sessions_player_id_idx").on(table.playerId),
  ]
);

export const games = pgTable(
  "games",
  {
    gameId: uuid("game_id").primaryKey().defaultRandom(),
    inviteCode: text("invite_code").notNull().unique(),
    inviteToken: text("invite_token").notNull().unique(),
    hostPlayerId: uuid("host_player_id")
      .notNull()
      .references(() => players.playerId, { onDelete: "restrict" }),
    state: text("state").notNull(),
    aggregate: jsonb("aggregate").$type<GameAggregate>().notNull(),
    sequence: integer("sequence").notNull().default(0),
    ...metaData
  },
  (table) => [
    index("games_host_player_id_idx").on(table.hostPlayerId),
    index("games_state_idx").on(table.state),]

);

export const gameMembers = pgTable(
  "game_members",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.gameId, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.playerId, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.gameId, table.playerId] }),
    index("game_members_player_id_idx").on(table.playerId),
  ],
);

export const realtimeEvents = pgTable(
  "realtime_events",
  {
    eventId: uuid("event_id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.gameId, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    event: jsonb("event").$type<RealtimeEventEnvelope>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("realtime_events_game_sequence_idx").on(table.gameId, table.sequence),
  ]
);

export const migrationLocks = pgTable("migration_locks", {
  id: integer("id").primaryKey().default(sql`1`),
  note: text("note").notNull().default("hidrseekr"),
});
