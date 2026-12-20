# HidrSeekr API

This TypeScript and Express service provides health checks and a two-phone WebSocket relay at `/v1/relay`. It requires no account, database, migration, cache or credentials.

Use Node 25.9.0 from `.nvmrc`. Run `npm ci` and `npm run dev`. The default port is 3000. Optionally set `PORT` in the environment or copy `.env.example` to `.env` for development.

Run `curl http://localhost:3000/up`. Both `GET /up` and `GET /v1/up` return HTTP 200 with `{"ok":true}`. Other paths return a JSON 404.

Run `npm run typecheck`, `npm test` and `npm run build`. Use `npm start` to run the compiled server.

## DigitalOcean App Platform

Deploy the API repository as a web service using the [Node.js buildpack](https://docs.digitalocean.com/products/app-platform/reference/buildpacks/nodejs/). Build with `npm run build` and run with `npm start`. Keep development dependencies available during compilation.

Set the HTTP port and `PORT` to the same value, for example `8080`. Set the HTTP health check path to `/up`. Verify the public HTTPS endpoint returns `{"ok":true}` after deployment.

Use one instance and one process for the in-memory relay. A restart or redeploy will end active test sessions.

The [two-phone field test](../hidrseekr-ios/docs/TWO_PHONE_TEST_PLAN.md) is planned. See the [relay protocol and Swift fixtures](docs/RELAY.md). Run `npm run smoke` for the local two-client check.

See the [Phase 1 API implementation plan](docs/PHASE_1_API_IMPLEMENTATION_PLAN.md) and [implementation agent prompt](docs/PHASE_1_API_AGENT_PROMPT.md).
