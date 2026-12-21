# HidrSeekr database baseline

The database now starts with one Drizzle migration, `0000_initial.sql`. All players are guests until the separate sign-in feature launches. The account and guest claim flows below describe that future feature.

## Accounts and guest play

- Once sign-in launches, hosting requires a signed-in account. Sign in with Apple is the first sign-in method. Friends can accept an invite as guests with just a display name or use the usual player number fallback.
- Guests play, score and win on equal terms. Everyone sees the live leaderboard and final results.
- Signed-in players get a persistent profile and personal game history whether they host or join. Use their account ID to calculate lifetime statistics across games.
- Future achievements and paid upgrades through in-app purchases will require an account. Signing in alone does not grant paid features. Add purchase and achievement records when those features are designed.

## Saving a guest result

- On the final scorecard, offer guests **Sign in with Apple to save this game**. Guests can view the results without signing in.
- After sign-in, the server verifies that the guest played in that seat and links the existing `game_players` row to their new or existing profile. A name or player number alone is insufficient proof.
- The game appears in personal history and counts once toward lifetime statistics. Repeating the request for the same account is safe. Another account cannot claim a linked result.
- Canceling sign-in allows another attempt while the final scorecard is open. Dismissing it permanently ends the opportunity to claim an unlinked result. Discard the claim credential on dismissal and invalidate it on the server. Later sign-in cannot recover that game. The game and its scores remain in other players’ history.

## Six tables

| Table | What it stores |
| --- | --- |
| `users` | Stable HidrSeekr account UUID and creation time. |
| `user_identities` | Sign-in provider, provider subject ID and `user_id` referencing `users`. The pair (`provider`, `subject`) is unique. One account can have multiple sign-in methods. |
| `user_profiles` | One profile per user. Use `user_id` as the primary key and a foreign key to `users`. Store the display name and last update time. |
| `games` | Game UUID, host player number, start and end times, round count and end reason. |
| `game_players` | Game ID, player number, optional profile reference (`user_id` → `user_profiles.user_id`), cumulative hiding time and message count. Key by game ID and player number. |
| `rounds` | Game ID, round number, hider’s player number, start and end times, outcome and credited hiding time. Key by game ID and round number. |

## Future Android support

Use the HidrSeekr account ID for profiles, history, achievements and future purchase entitlements. Apple is the only provider planned for launch. A future Android sign-in method can link to the same account after the player proves ownership of both identities. Never merge accounts by matching names or email addresses. No Android implementation is needed now.

## Rules

- Player numbers stay with each person as roles change. The host stays the same when the hider changes. Guests have a null profile reference. Use their chosen name during play and their player number in saved history.
- Store the display name only in `user_profiles`. Look it up when displaying results so a rename appears in every past game. Keep sign-in identifiers out of game results.
- Link each round’s hider to a player in that same game. Require profile display names and game scores, positive player and round numbers, nonnegative counts and durations, and an end time at or after the start time.
- Save credited time in milliseconds. Add it across rounds before rounding down to seconds for the leaderboard. Include the head start and use the accepted Found photo’s send time. A rejected photo costs no time. Exclude development pauses.
- Record interrupted rounds separately from completed rounds. Preserve the server’s score at game end. Declare winners only for finished games.
- Save the game, players and rounds together in one transaction at game end. Index games by end time and player history by user ID. Keep GPS data and photos out of these tables.

## Alpha cutover completed

The one-time DigitalOcean job checked the database and both prior migration hashes, locked the old tables, applied the new schema and tested a two-round write inside a savepoint. It rolled back the sample data and replaced the old history tables and ledger in one transaction. Future deployments use the standard Drizzle migrator and verify the ledger and schema.

The disposable PostgreSQL test exercises a three-round relay session, profile renames, multiple providers, guest history, transaction rollback and schema drift. When sign-in launches, add tests for guest claims, retries, cancellation, expiry on dismissal and attempts to claim another player’s result.
