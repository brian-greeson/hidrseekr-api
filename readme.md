# HidrSeekr API

This TypeScript and Express scaffold serves a health check. It requires no account, database, migration, cache or credentials.

Use Node 25.9.0 from `.nvmrc`. Run `npm ci` and `npm run dev`. The default port is 3000. Optionally set `PORT` in the environment or copy `.env.example` to `.env` for development.

Run `curl http://localhost:3000/up`. Both `GET /up` and `GET /v1/up` return HTTP 200 with `{"ok":true}`. Other paths return a JSON 404.

Run `npm run typecheck`, `npm test` and `npm run build`. Use `npm start` to run the compiled server. The container listens on port 3000 by default.

The [two-phone field test](../hidrseekr-ios/docs/TWO_PHONE_TEST_PLAN.md) is planned. This scaffold does not yet relay messages.
