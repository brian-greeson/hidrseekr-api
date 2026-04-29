import { sql } from "drizzle-orm";
import {
  geometry,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { NotificationPreferences } from "../domain/types.js";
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
  lastLogin: timestamp("last_login", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  ...metaData
});

export const playerPasswords = pgTable("player_passwords", {
  playerId: uuid("player_id")
    .primaryKey()
    .references(() => players.playerId, { onDelete: "cascade" }),
  password: text("password"),
  ...metaData
}

)


export const appSessions = pgTable("app_sessions",
  {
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

export const rounds = pgTable("rounds",
  {
    roundId: uuid("game_id").primaryKey().defaultRandom(),
    hiderId: uuid("hider_id")
      .notNull()
      .references(() => players.playerId),
    hiderScore: integer("hider_score").default(0),
    roundStart: timestamp("round_start"),
    roundEnd: timestamp("round_end"),
    ...metaData
  }
)

export const games = pgTable("games",
  {
    gameId: uuid("game_id").primaryKey().defaultRandom(),
    title: text("title"),
    inviteCode: text("invite_code").notNull().unique(),
    inviteToken: text("invite_token").notNull().unique(),
    inviteLink: text("invite_link"),
    hostId: uuid("host_id").notNull()
      .references(() => players.playerId),
    state: text("state").notNull(),
    currentRoundId: uuid("currentRoundId").references(() => rounds.roundId, { onDelete: 'restrict' }),
    gameEnd: timestamp("game_end", { withTimezone: true, mode: "date" }),
    gameStart: timestamp("game_start", { withTimezone: true, mode: "date" }),
    startCoordinate: geometry('location', { type: 'point', mode: 'tuple', srid: 4326 }).notNull(),
    rules: jsonb("rules"),
    rulesSchema: integer("rules_schema").default(1),
    ...metaData
  },
  (table) => [
    index("games_host_id_idx").on(table.hostId),
    index("games_state_idx").on(table.state),
    index('spatial_index').using('gist', table.startCoordinate),
  ]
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
    joinedAt: timestamp("joined_at")
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.gameId, table.playerId] }),
    index("game_members_player_id_idx").on(table.playerId),
  ],
);




// export const realtimeEvents = pgTable(
//   "realtime_events",
//   {
//     eventId: uuid("event_id").primaryKey().defaultRandom(),
//     gameId: uuid("game_id")
//       .notNull()
//       .references(() => games.gameId, { onDelete: "cascade" }),
//     sequence: integer("sequence").notNull(),
//     event: jsonb("event").$type<RealtimeEventEnvelope>().notNull(),
//     createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
//       .notNull()
//       .defaultNow(),
//   },
//   (table) => [
//     index("realtime_events_game_sequence_idx").on(table.gameId, table.sequence),
//   ]
// );

export const migrationLocks = pgTable("migration_locks", {
  id: integer("id").primaryKey().default(sql`1`),
  note: text("note").notNull().default("hidrseekr"),
});

