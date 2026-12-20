import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";

const server = createServer(createApp());
let baseURL: string;

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  baseURL = `http://127.0.0.1:${address.port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test.each(["/up"])("GET %s reports healthy", async (path) => {
  const response = await fetch(baseURL + path);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
});

test("unregistered routes return a JSON 404", async () => {
  const response = await fetch(baseURL + "/v1/up");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});

test("iOS invite association and non-consuming fallback preserve leading zeroes", async () => {
  const association = await fetch(baseURL + "/.well-known/apple-app-site-association");
  expect(await association.json()).toMatchObject({
    applinks: {
      details: [{ appIDs: ["27C878UH3T.com.hidrseekr.app"], components: [{ "/": "/join/*" }] }],
    },
  });
  const page = await fetch(baseURL + "/join/004201");
  expect(await page.text()).toContain("hidrseekr://join/004201");
  expect((await fetch(baseURL + "/join/invalid")).status).toBe(404);
});
