-- Adopt the original Admin-created tables without changing their data.
-- Drizzle executes this and all pending steps in one transaction.
DO $baseline$
BEGIN
  IF to_regclass('public.phase1_games') IS NULL AND to_regclass('public.phase1_players') IS NULL THEN
    CREATE TABLE public.phase1_games (
      id uuid PRIMARY KEY, started timestamptz NOT NULL, ended timestamptz NOT NULL,
      rounds integer NOT NULL, reason text NOT NULL
    );
    CREATE TABLE public.phase1_players (
      game_id uuid NOT NULL, role text NOT NULL, messages integer NOT NULL,
      CONSTRAINT phase1_players_game_id_role_pk PRIMARY KEY (game_id,role),
      CONSTRAINT phase1_players_game_id_phase1_games_id_fk FOREIGN KEY (game_id)
        REFERENCES public.phase1_games(id)
    );
  ELSE
    -- Accept only known, complete layouts, including the earlier manual scoring upgrade.
    IF (SELECT jsonb_object_agg(c.relname || '.' || a.attname,
              a.atttypid::regtype::text || CASE WHEN a.attnotnull THEN '!' ELSE '' END)
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON c.oid=a.attrelid
        WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
          AND c.relname IN ('phase1_games','phase1_players') AND a.attnum>0 AND NOT a.attisdropped)
        IS DISTINCT FROM
        ('{"phase1_games.id":"uuid!","phase1_games.started":"timestamp with time zone!",
           "phase1_games.ended":"timestamp with time zone!","phase1_games.rounds":"integer!",
           "phase1_games.reason":"text!","phase1_players.game_id":"uuid!",
           "phase1_players.role":"text!","phase1_players.messages":"integer!"}'::jsonb ||
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
           AND table_name='phase1_players' AND column_name='player_name')
         THEN '{"phase1_players.player_name":"text","phase1_players.hiding_seconds":"integer"}'::jsonb
         ELSE '{}'::jsonb END)
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.phase1_games')
                   AND pg_get_constraintdef(oid)='PRIMARY KEY (id)')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.phase1_players')
                   AND pg_get_constraintdef(oid)='PRIMARY KEY (game_id, role)')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.phase1_players')
                   AND confrelid=to_regclass('public.phase1_games')
                   AND pg_get_constraintdef(oid)='FOREIGN KEY (game_id) REFERENCES phase1_games(id)')
    THEN RAISE EXCEPTION 'Unrecognized HidrSeekr history schema. No changes applied.';
    END IF;
  END IF;
END
$baseline$;
