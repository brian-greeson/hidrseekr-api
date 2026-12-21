-- Historical rounds have no known score. Leave both fields nullable.
ALTER TABLE public.phase1_players
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS hiding_seconds integer;
