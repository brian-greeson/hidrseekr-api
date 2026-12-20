# HidrSeekr API

This TypeScript and Express service provides health checks and a two-phone WebSocket relay at `/v1/relay`. Live play requires no account or database. The admin dashboard can connect to PostgreSQL for completed game history.

Use Node 25.9.0 from `.nvmrc`. Run `npm ci` and `npm run dev`. The default port is 3000. Optionally set `PORT` in the environment or copy `.env.example` to `.env` for development.

Run `curl http://localhost:3000/up`. Both `GET /up` and `GET /v1/up` return HTTP 200 with `{"ok":true}`. Other paths return a JSON 404.

Run `npm run typecheck`, `npm test` and `npm run build`. Use `npm start` to run the compiled server.

## DigitalOcean App Platform

Deploy the API repository as a web service using the [Node.js buildpack](https://docs.digitalocean.com/products/app-platform/reference/buildpacks/nodejs/). Build with `npm run build` and run with `npm start`. Keep development dependencies available during compilation.

Set the HTTP port and `PORT` to the same value, for example `8080`. Set the HTTP health check path to `/up`. Verify the public HTTPS endpoint returns `{"ok":true}` after deployment.

Use one instance and one process for the in-memory relay. A restart or redeploy will end active test sessions.

The [two-phone field test](../TWO_PHONE_TEST_PLAN.md) is planned. See the [relay protocol and Swift fixtures](docs/RELAY.md). Run `npm run smoke` for the local two-client check.

See the [Phase 1 API implementation plan](docs/PHASE_1_API_IMPLEMENTATION_PLAN.md) and [implementation agent prompt](docs/PHASE_1_API_AGENT_PROMPT.md).


## Admin

Start from the repository root with `npm run dev` or `npm run build` then `npm start`. Both read the ignored local `.env`. Open [Admin](http://localhost:3000/admin) on the same port. On DigitalOcean, configure the following as runtime secrets and open `/admin` over HTTPS.

- `ADMIN_PASSWORD` enables sign-in. Set a strong, unique password before public use. An unset password disables access to admin data and actions. A server restart signs everyone out. Sessions last one hour.
- `DATABASE_URL` is an optional PostgreSQL connection string. Use the database connection details for that environment. A developer's localhost database is separate from the deployed app. The database role needs schema creation and table ownership for setup or reset. After setup, ordinary operation needs read and insert access to the two Phase 1 tables.

Overview counts pairings since startup. In progress shows playing, paused and reconnecting sessions. Games includes waiting hosts. Open a game to inspect its last reported geometry, shared center and seeker sample. The hider's private GPS fix stays on the phone. Disconnecting a paired client allows it to resume. Ending a game removes both roles permanently.

### Database setup and reset

The Database tab checks the public schema on demand. An empty database offers **Create Phase 1 tables**. An exact match for the previous game's seven tables offers **Reset legacy database**. Back up the database before confirming. Typing `RESET` and confirming drops players, player_passwords, app_sessions, game_members, games, rounds and migration_locks, including all their data. The transaction rechecks the schema under lock, uses no cascading drops, and creates the new tables. Unrelated tables, extensions and Drizzle migration metadata are left alone. Partial or mixed game schemas disable setup. No reset runs at startup.

Once ready, the explorer shows `phase1_games` and `phase1_players`. When a paired session ends, the service saves its start and end times, round count, end reason and per-role message counts. Each role represents one anonymous participant per game. Live coordinates, pairing credentials and tokens are never archived. History is best effort. Unavailable storage or a process restart can leave games out of history. Live relay operation continues independently.

Run `npm test` for HTTP, relay and admin checks. Run `npm run test:history` with local PostgreSQL tools (initdb and pg_ctl) to verify detection, reset, rollback and history in a disposable cluster. The test ignores the configured database.
