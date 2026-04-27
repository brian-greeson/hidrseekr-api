CREATE TABLE "app_sessions" (
	"session_id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"player_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_members" (
	"game_id" uuid,
	"player_id" uuid,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "game_members_pkey" PRIMARY KEY("game_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "games" (
	"game_id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"title" text,
	"invite_code" text NOT NULL UNIQUE,
	"invite_token" text NOT NULL UNIQUE,
	"invite_link" text,
	"host_id" uuid NOT NULL,
	"state" text NOT NULL,
	"currentRoundId" uuid,
	"game_end" timestamp,
	"game_start" timestamp,
	"rules" jsonb,
	"rules_schema" integer DEFAULT 1,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "migration_locks" (
	"id" integer PRIMARY KEY DEFAULT 1,
	"note" text DEFAULT 'hidrseekr' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_passwords" (
	"player_id" uuid PRIMARY KEY,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"player_id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"apple_subject" text UNIQUE,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"notification_preferences" jsonb NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rounds" (
	"game_id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"hider_id" uuid NOT NULL,
	"hider_score" integer DEFAULT 0,
	"round_start" timestamp,
	"round_end" timestamp,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "app_sessions_player_id_idx" ON "app_sessions" ("player_id");--> statement-breakpoint
CREATE INDEX "game_members_player_id_idx" ON "game_members" ("player_id");--> statement-breakpoint
CREATE INDEX "games_host_id_idx" ON "games" ("host_id");--> statement-breakpoint
CREATE INDEX "games_state_idx" ON "games" ("state");--> statement-breakpoint
ALTER TABLE "app_sessions" ADD CONSTRAINT "app_sessions_player_id_players_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("player_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "game_members" ADD CONSTRAINT "game_members_game_id_games_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "games"("game_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "game_members" ADD CONSTRAINT "game_members_player_id_players_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("player_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_host_id_players_player_id_fkey" FOREIGN KEY ("host_id") REFERENCES "players"("player_id");--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_currentRoundId_rounds_game_id_fkey" FOREIGN KEY ("currentRoundId") REFERENCES "rounds"("game_id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "player_passwords" ADD CONSTRAINT "player_passwords_player_id_players_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("player_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_hider_id_players_player_id_fkey" FOREIGN KEY ("hider_id") REFERENCES "players"("player_id");