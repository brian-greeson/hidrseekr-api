import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const time = (name: string) => timestamp(name, { withTimezone: true }).notNull();
const duration = () => bigint("hiding_ms", { mode: "number" }).notNull();
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: time("created_at").defaultNow(),
});
export const identities = pgTable(
  "user_identities",
  {
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.subject] }),
    index("identity_user_idx").on(t.userId),
    check("identity_provider", sql`btrim(provider) <> ''`),
    check("identity_subject", sql`btrim(subject) <> ''`),
  ],
);
export const profiles = pgTable(
  "user_profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    displayName: text("display_name").notNull(),
    updatedAt: time("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  () => [check("profile_name", sql`btrim(display_name) <> ''`)],
);
export const games = pgTable(
  "games",
  {
    id: uuid("id").primaryKey(),
    host: integer("host_player_number").notNull(),
    started: time("started_at"),
    ended: time("ended_at"),
    roundCount: integer("round_count").notNull(),
    reason: text("end_reason").notNull(),
  },
  (t) => [
    index("games_ended_idx").on(t.ended, t.id),
    check("games_host", sql`host_player_number > 0`),
    check("games_count", sql`round_count >= 0`),
    check("games_time", sql`ended_at >= started_at`),
  ],
);
export const players = pgTable(
  "game_players",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id),
    number: integer("player_number").notNull(),
    userId: uuid("user_id").references(() => profiles.userId),
    messages: integer("messages").notNull(),
    hidingMs: duration(),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.number] }),
    index("player_history_idx").on(t.userId),
    check("player_number_positive", sql`player_number > 0`),
    check("player_messages", sql`messages >= 0`),
    check("player_time", sql`hiding_ms >= 0`),
  ],
);
export const rounds = pgTable(
  "rounds",
  {
    gameId: uuid("game_id").notNull(),
    number: integer("round_number").notNull(),
    hider: integer("hider_number").notNull(),
    started: time("started_at"),
    ended: time("ended_at"),
    outcome: text("outcome").notNull(),
    hidingMs: duration(),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.number] }),
    foreignKey({ columns: [t.gameId, t.hider], foreignColumns: [players.gameId, players.number] }),
    check("round_number_positive", sql`round_number > 0`),
    check("round_time", sql`ended_at >= started_at`),
    check("round_duration", sql`hiding_ms >= 0`),
    check("round_outcome", sql`outcome = 'completed' OR outcome = 'interrupted'`),
  ],
);
