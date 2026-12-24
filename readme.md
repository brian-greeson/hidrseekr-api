# HidrSeekr API

This TypeScript and Express service provides health checks and a two-phone game server at `/relay`. Players pair without accounts. The relay runs games in memory, saves restart checkpoints to Valkey and writes completed history to PostgreSQL.

Use Node 25.9.0 with nvm or mise. Keep `.nvmrc`, `mise.toml` and `package.json` in sync. Run `npm ci` and `npm run dev`. The default port is 3000. Optionally set `PORT` in the environment or copy `.env.example` to `.env` for development.

Run `curl http://localhost:3000/up`. `GET /up` returns HTTP 200 with `{"ok":true}`. Use the [relay contract](docs/RELAY.md) for messages, recovery and role visibility. See [player and device tests](https://github.com/brian-greeson/hidrseekr-ios/blob/main/docs/TWO_PHONE_TEST_PLAN.md) for app behavior.

| Endpoint | Behavior |
| --- | --- |
| GET `/.well-known/apple-app-site-association` | Associates invitation links with the iOS app. |
| GET `/join/:code` | Returns an invitation page for six digits without consuming the code. The relay checks validity on join. |
| WebSocket `/relay` | Handles pairing, player input and game state. Use WSS outside local simulation. |
| GET and PUT `/photos/:session/:round/:id` | The photo router checks role credentials and round access. Transfers require private storage. |
| `/admin` | The admin router serves the UI. Data and actions require configured sign-in. |

[The HTTP app](src/app.ts) mounts the photo and admin routers when supplied. [The relay](src/relay.ts) supplies both. Unmatched HTTP requests reach the JSON 404 handler.

Run `npm run typecheck`, `npm test` and `npm run build`. Use `npm start` to run the compiled server.

## Server architecture

[relay.ts](src/relay.ts) handles sockets and routes. [sessions.ts](src/sessions.ts) pairs players, binds roles and coordinates saves. [game.ts](src/game.ts) validates input, advances time and builds role-specific views. [engine.ts](src/engine.ts), [geometry.ts](src/geometry.ts), [islands.ts](src/islands.ts) and [questions.ts](src/questions.ts) apply the rules. [Recovery](src/recovery.ts) restores checkpoints. [History](src/history.ts) saves completed results.

## DigitalOcean App Platform

Deploy the API repository as a web service using the [Node.js buildpack](https://docs.digitalocean.com/products/app-platform/reference/buildpacks/nodejs/). Build with `npm run build` and run with `npm start`. Keep development dependencies available during compilation.

Set the HTTP port and `PORT` to the same value, for example `8080`. Set the HTTP health check path to `/up`. Confirm the intended commit is active in App Platform before checking the service. Verify the public HTTPS endpoint returns `{"ok":true}` after deployment.

Use one instance and one process for the in-memory game engine. Both phones and the relay need the recovery update together.

### Recovery storage

Use `VALKEY_URL=redis://127.0.0.1:6379` locally. On DigitalOcean, bind the API runtime variable `VALKEY_URL` to `${app-valkey-sfo.DATABASE_URL}` using [App Platform database variables](https://docs.digitalocean.com/products/app-platform/how-to/use-environment-variables/). Keep the existing `DATABASE_URL` for PostgreSQL. Never copy a production credential to a phone or a committed file. Use a private, persistent Valkey instance with no eviction and enough memory for active games and pending archives. Run one writer per store. The current format uses Node V8 serialization, version 1.

When configured, the relay loads saved games before listening. A failed initial read stops startup. A missing URL enables memory-only operation without restart protection. During play routine snapshots run asynchronously once a second. Critical changes wait for storage before confirmation. The server retries failed writes. A single Valkey node cannot protect against losing the node itself.

Completed games remain pending in Valkey until PostgreSQL confirms the entire archive. A retry checks an existing game and its player and round rows before cleanup. Missing PostgreSQL configuration leaves completed games awaiting archive. Check logs for failed writes and monitor Valkey memory. Run `TEST_VALKEY_URL=redis://127.0.0.1:6379 npm test` to include restart and archive retry tests with a unique key prefix.

#### Game cache cleanup

When Valkey is configured, the single relay process clears stale snapshots daily at midnight UTC. It also catches up after startup if there is no successful run for the current UTC day. An interrupted run retries after an hour. The relay saves the last automatic run time, cleared count and failure status in `:cleanup`. Admin shows the last result and next scheduled run in your local time. Manual cleanup leaves the schedule unchanged. Both paths use the same age check and atomic archive preservation.

#### Manual cache cleanup

Open **Admin → Cache** to review Valkey snapshots. A completed snapshot becomes stale strictly more than 30 days after the game ended. Refresh recalculates eligibility. Active and resumable games are protected. Successfully archived games normally disappear from the cache immediately.

Review the oldest 50 eligible games and confirm **Clear** to remove those full snapshots and their revision entries. If the selection changes, refresh and review it again. Each removal atomically preserves the pending score summary and photo cleanup keys in the separate `:archives` hash. The relay continues retrying after a restart and removes the compact job when PostgreSQL confirms the archive. The awaiting count includes both full and compact pending jobs. Investigate PostgreSQL availability if that count stays high. PostgreSQL history has no expiration under this policy.

## Testing

Run `npm run smoke` for a local two-client game. Use [relay tests](test/relay.test.ts) for protocol and consent, [recovery tests](test/recovery.test.ts) with a dedicated test Valkey for restart behavior and `npm run test:history` for disposable PostgreSQL checks. Keep the [wire fixtures](docs/fixtures/relay.json) aligned with the [Swift decoder tests](https://github.com/brian-greeson/hidrseekr-ios/blob/main/HidrSeekrTests/RelayTests.swift).

See [location and access checks](docs/PRIVACY.md) before enabling a public environment.

## Admin

Start from the repository root with `npm run dev` or `npm run build` then `npm start`. Both read the ignored local `.env`. Open [Admin](http://localhost:3000/admin) on the same port. On DigitalOcean, configure the following as runtime secrets and open `/admin` over HTTPS.

- `ADMIN_PASSWORD` enables sign-in. Set a strong, unique password before public use. An unset password disables access to admin data and actions. A server restart signs everyone out. Sessions last one hour.
- `DATABASE_URL` is an optional PostgreSQL connection string. Use the database connection details for that environment. A developer's localhost database is separate from the deployed app. The migration job needs schema creation permission. The running API needs read and insert access to games, game_players and rounds, plus read access to user_profiles.

Overview counts pairings since startup. Games includes waiting hosts. Open a game for its live overlay, both accepted positions, accuracy, source, sample age, separation, trigger radius and connection state. A paired game times out only after both phones have been offline for more than four continuous hours. Ending a game removes both roles.

### Database migrations

Edit [the Drizzle schema](src/db/schema.ts), run `npm run db:generate -- --name=short_description`, and review the generated SQL. Commit the SQL, journal and snapshots together. Never edit an applied migration. Run `npm run db:check` and `npm run test:history` before pushing.

The build runs `npm run db:check` to verify the migration files and compare the latest snapshot with the TypeScript schema. A missing migration stops the build. After migration, the deployment job checks column types, nullability and constraints against PostgreSQL. The admin page reports incompatible tables as unknown and history writes stop until the schema is repaired.

For local setup, set `DATABASE_URL` in the environment or the ignored local `.env`, then run `npm run build` and `npm run db:migrate`. The admin database view is read-only. Only the migration command creates or updates tables.

DigitalOcean runs the [migrate job](config/migrate-job.json) before deploying the web service. This file is the component definition, not a full app spec. Keep the job on the same branch as the API, with the same managed PostgreSQL URL and CA bindings. A failure stops the rollout. Inspect the job log and resolve the cause before retrying. The job needs table creation and ownership rights. Use additive changes compatible with the currently running API, and remove old columns only in a later release.

The runner serializes upgrades with a PostgreSQL advisory lock and checks the journal against `public.__hidrseekr_migrations`. The [database baseline](drizzle/0000_initial.sql) defines the initial schema. Server startup restores games but never runs migrations. The application tables are `users`, `user_identities`, `user_profiles`, `games`, `game_players` and `rounds`. Account sign-in is a separate feature. Current games use guest player numbers in saved history. Live names still appear on the scorecard. Guest profile references are null. Player numbers persist through swaps. Round hiders reference players in the same game. The disposable history test covers profile renames, multiple identities, guest history and rollback.

At game end the server saves the game, per-player messages and totals, and each started round in one transaction. Round durations use credited milliseconds. Confirmed finds end at photo receipt. Interrupted rounds preserve the last score. Admin shows Games, Players and Rounds. No coordinates, trails, outlines or credentials are archived. Live play continues when optional storage is unavailable. Run `npm run test:history` with initdb and pg_ctl installed for a disposable cluster test. It ignores the configured database.

## Two-phone questions

Run matching API and iOS builds. Start a round and tap Questions during Chase on the seeker map. Both calculated cards and the question timer work without a database or object storage.

For photo delivery set `S3_URL`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY` in the API environment. Use the private sfo3 Space in `.env.example` with permission to put, get and delete question photos. Set `NODE_ENV=production` on the hosted instance. Never include these credentials in the app. Missing storage configuration returns HTTP 503 for photo transfers.

Photos are private and identified by round and question. Reset and session end initiate object deletion with retries. A process crash or persistent storage outage can leave unreachable objects. Use a bucket lifecycle expiration rule scoped to `question-photos/` as a backstop, allowing enough time for active play. No bucket settings are changed by this app.

## Paired round UI

Deploy the matching relay and iOS app together. The hosted relay must serve the Apple association file at `/.well-known/apple-app-site-association` and the invite fallback at `/join/{code}`. The app target uses Associated Domains for the hosted relay. Verify the signing profile includes the capability before distribution. The share sheet can send the game link through Messages. The six-digit code also works for simulator and custom relay testing.

Find requests use the same private photo store as question answers. See [the relay protocol](docs/RELAY.md#invites-finds-and-role-changes) for decisions and role changes.

### Game sounds on locked iPhones

Enable Push Notifications for the com.hidrseekr.app App ID and regenerate signing profiles.
Set APNS_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY on the relay as secrets. Use the
Apple APNs signing key's complete .p8 text with real newlines or escaped \n separators.
Debug builds target Apple's sandbox and distribution builds target production.
The relay keeps device tokens only on paired sockets. It sends a default sound with
generic event text and no photo, location, answer or join code. Alerts expire immediately.
Without these settings, phones use local notifications when they receive game updates.

To check delivery, pair two signed phones, allow notifications and background location,
and start GPS play. Lock the hider's phone, ask a question, then unlock and answer
while the seeker's phone is locked. Check for a single sound per event and no repeats
on unlock. A disconnected game continues. Each phone can resume independently.
