CREATE TABLE "games" (
	"id" uuid PRIMARY KEY NOT NULL,
	"host_player_number" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"round_count" integer NOT NULL,
	"end_reason" text NOT NULL,
	CONSTRAINT "games_host" CHECK (host_player_number > 0),
	CONSTRAINT "games_count" CHECK (round_count >= 0),
	CONSTRAINT "games_time" CHECK (ended_at >= started_at)
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"provider" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "user_identities_provider_subject_pk" PRIMARY KEY("provider","subject"),
	CONSTRAINT "identity_provider" CHECK (btrim(provider) <> ''),
	CONSTRAINT "identity_subject" CHECK (btrim(subject) <> '')
);
--> statement-breakpoint
CREATE TABLE "game_players" (
	"game_id" uuid NOT NULL,
	"player_number" integer NOT NULL,
	"user_id" uuid,
	"messages" integer NOT NULL,
	"hiding_ms" bigint NOT NULL,
	CONSTRAINT "game_players_game_id_player_number_pk" PRIMARY KEY("game_id","player_number"),
	CONSTRAINT "player_number_positive" CHECK (player_number > 0),
	CONSTRAINT "player_messages" CHECK (messages >= 0),
	CONSTRAINT "player_time" CHECK (hiding_ms >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_name" CHECK (btrim(display_name) <> '')
);
--> statement-breakpoint
CREATE TABLE "rounds" (
	"game_id" uuid NOT NULL,
	"round_number" integer NOT NULL,
	"hider_number" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"hiding_ms" bigint NOT NULL,
	CONSTRAINT "rounds_game_id_round_number_pk" PRIMARY KEY("game_id","round_number"),
	CONSTRAINT "round_number_positive" CHECK (round_number > 0),
	CONSTRAINT "round_time" CHECK (ended_at >= started_at),
	CONSTRAINT "round_duration" CHECK (hiding_ms >= 0),
	CONSTRAINT "round_outcome" CHECK (outcome = 'completed' OR outcome = 'interrupted')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_user_id_user_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_profiles"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_game_id_hider_number_game_players_game_id_player_number_fk" FOREIGN KEY ("game_id","hider_number") REFERENCES "public"."game_players"("game_id","player_number") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "games_ended_idx" ON "games" USING btree ("ended_at","id");--> statement-breakpoint
CREATE INDEX "identity_user_idx" ON "user_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "player_history_idx" ON "game_players" USING btree ("user_id");