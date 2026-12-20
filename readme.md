# HidrSeekr API

This TypeScript and Express service provides health checks and a two-phone game server at `/relay`. Live play requires no account or database. The admin dashboard can connect to PostgreSQL for completed game history.

Use Node 25.9.0 from `.nvmrc`. Run `npm ci` and `npm run dev`. The default port is 3000. Optionally set `PORT` in the environment or copy `.env.example` to `.env` for development.

Run `curl http://localhost:3000/up`. `GET /up` returns HTTP 200 with `{"ok":true}`. Other paths return a JSON 404.

Run `npm run typecheck`, `npm test` and `npm run build`. Use `npm start` to run the compiled server.

## DigitalOcean App Platform

Deploy the API repository as a web service using the [Node.js buildpack](https://docs.digitalocean.com/products/app-platform/reference/buildpacks/nodejs/). Build with `npm run build` and run with `npm start`. Keep development dependencies available during compilation.

Set the HTTP port and `PORT` to the same value, for example `8080`. Set the HTTP health check path to `/up`. Verify the public HTTPS endpoint returns `{"ok":true}` after deployment.

Use one instance and one process for the in-memory game engine. A restart or redeploy will end active test sessions.

The [two-phone field test](../TWO_PHONE_TEST_PLAN.md) covers paired play. See the [game protocol and Swift fixtures](docs/RELAY.md). Run `npm run smoke` for the local two-client check.

See the [Phase 1 API implementation plan](docs/PHASE_1_API_IMPLEMENTATION_PLAN.md) and [implementation agent prompt](docs/PHASE_1_API_AGENT_PROMPT.md).


## Admin

Start from the repository root with `npm run dev` or `npm run build` then `npm start`. Both read the ignored local `.env`. Open [Admin](http://localhost:3000/admin) on the same port. On DigitalOcean, configure the following as runtime secrets and open `/admin` over HTTPS.

- `ADMIN_PASSWORD` enables sign-in. Set a strong, unique password before public use. An unset password disables access to admin data and actions. A server restart signs everyone out. Sessions last one hour.
- `DATABASE_URL` is an optional PostgreSQL connection string. Use the database connection details for that environment. A developer's localhost database is separate from the deployed app. The database role needs schema creation permission for setup. After setup, ordinary operation needs read and insert access to the two Phase 1 tables.

Overview counts pairings since startup. Games includes waiting hosts. Open a game for its live overlay, both accepted positions, accuracy, source, sample age, separation, trigger radius and pause state. Disconnecting a paired client allows it to resume within 60 seconds. Ending a game removes both roles.

### Database setup

Use a fresh database or empty the dedicated game tables explicitly during alpha cutover. The Database tab creates the two empty history tables on request. Startup never drops tables or migrates data.

Completed sessions record timing, round count, end reason and anonymous per-role message counts in `phase1_games` and `phase1_players`. No coordinates, trails, outlines or credentials are archived. Live play continues when optional storage is unavailable. Run `npm run test:history` with initdb and pg_ctl installed for a disposable cluster test. It ignores the configured database.

## Two-phone questions

Run matching API and iOS builds. Start Chase and tap Questions on the seeker map. Both calculated cards and the question timer work without a database or object storage.

For photo delivery set `S3_URL`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY` in the API environment. Use the private sfo3 Space in `.env.example` with permission to put, get and delete question photos. Set `NODE_ENV=production` on the hosted instance. Never include these credentials in the app. Missing storage configuration returns HTTP 503 for photo transfers.

Photos are private and identified by round and question. Reset and session end initiate object deletion with retries. A process crash or persistent storage outage can leave unreachable objects. Use a bucket lifecycle expiration rule scoped to `question-photos/` as a backstop, allowing enough time for active play. No bucket settings are changed by this app.

## Paired round UI

Deploy the matching relay and iOS app together. The hosted relay must serve the Apple association file at `/.well-known/apple-app-site-association` and the invite fallback at `/join/{code}`. The app target uses Associated Domains for the hosted relay. Verify the signing profile includes the capability before distribution. The share sheet can send the game link through Messages. The six-digit code also works for simulator and custom relay testing.

Find requests use the same private photo store as question answers. See [the relay protocol](docs/RELAY.md#invites-finds-and-role-changes) for decisions and role changes.
