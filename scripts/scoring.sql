-- Existing Phase 1 databases only. Older player rows have no recorded score.
ALTER TABLE public.phase1_players
  ADD COLUMN player_name text,
  ADD COLUMN hiding_seconds integer;
