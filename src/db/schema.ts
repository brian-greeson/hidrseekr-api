import { integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const games = pgTable("phase1_games", {
  id: uuid("id").primaryKey(),
  started: timestamp("started", { withTimezone: true }).notNull(),
  ended: timestamp("ended", { withTimezone: true }).notNull(),
  rounds: integer("rounds").notNull(),
  reason: text("reason").notNull(),
});

export const players = pgTable(
  "phase1_players",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id),
    role: text("role").notNull(),
    messages: integer("messages").notNull(),
    playerName: text("player_name"),
    hidingSeconds: integer("hiding_seconds"),
  },
  (table) => [primaryKey({ columns: [table.gameId, table.role] })],
);
